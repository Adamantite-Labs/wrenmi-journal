import type {
  AttachmentMetadataPolicy,
  CreateAttachmentResponse,
  ImageOptimisation,
} from '@wrenmi/api-contract';
import { MAX_UPLOAD_FILE_BYTES, resolvedOptimisation } from '@wrenmi/api-contract';

import { optimiseImage, type NotOptimisedReason, type Optimised } from './optimise.js';
import { base64Of } from './base64.js';
import { call, type Transport } from './transport.js';

export interface TooLarge {
  readonly bytes: number;
  readonly maxBytes: number;
  readonly shortfallBytes: number;
  readonly canOptimise: boolean;
}

export interface IngestReport {
  readonly name: string;
  readonly policy: 'keep' | 'remove';
  readonly scrubbed: boolean;
  readonly recognised: boolean;
  readonly removedBytes: number;
  readonly originalBytes: number;
  readonly storedBytes: number;
  readonly notOptimisedBecause?: NotOptimisedReason;
  readonly tooLarge?: TooLarge;
}

export interface IngestQuestions {
  readonly metadata: boolean;
  readonly optimise: boolean;
  readonly kind?: 'image' | 'audio';
}

export interface IngestAnswers {
  readonly metadata?: 'keep' | 'remove';
  readonly optimise?: boolean;
}

export interface IngestOptions {
  readonly transport: Transport;
  readonly metadataPolicy: AttachmentMetadataPolicy;
  readonly imageOptimisation: ImageOptimisation;
  readonly onAsk?: ((file: File, asking: IngestQuestions) => Promise<IngestAnswers | null>) | undefined;
  readonly maxAttachmentBytes: number;
  readonly onTooLarge?: ((file: File, info: TooLarge) => Promise<'optimise' | 'cancel'>) | undefined;
  readonly onIngest?: ((report: IngestReport) => void) | undefined;
  readonly insert: (blobId: string, name: string) => void;
}

export async function ingestImages(images: readonly File[], options: IngestOptions): Promise<void> {
  for (const image of images) {
    const asking: IngestQuestions = {
      metadata: options.metadataPolicy === 'ask',
      optimise: options.imageOptimisation.policy === 'ask',
    };

    let answers: IngestAnswers = {};
    if (asking.metadata || asking.optimise) {
      const answered = (await options.onAsk?.(image, asking)) ?? null;
      if (answered === null) continue;
      answers = answered;
    }

    const policy: 'keep' | 'remove' =
      answers.metadata ?? (options.metadataPolicy === 'remove' ? 'remove' : 'keep');
    const wantsOptimise =
      answers.optimise ?? (options.imageOptimisation.policy === 'optimise' ? true : false);

    const original: Uint8Array<ArrayBuffer> = new Uint8Array(await image.arrayBuffer());
    let bytes: Uint8Array<ArrayBuffer> = original;
    let mediaType = image.type;
    let notOptimisedBecause: NotOptimisedReason | undefined;

    const optimise = async (): Promise<void> => {
      const result: Optimised | NotOptimisedReason = await optimiseImage(
        image,
        resolvedOptimisation(options.imageOptimisation),
      );
      if (typeof result === 'string') {
        notOptimisedBecause = result;
      } else {
        bytes = result.bytes;
        mediaType = result.mediaType;
        notOptimisedBecause = undefined;
      }
    };

    if (!wantsOptimise) {
      notOptimisedBecause = 'chose-original';
    } else if (policy === 'keep') {
      notOptimisedBecause = 'kept-metadata';
    } else {
      await optimise();
    }

    if (options.maxAttachmentBytes > 0 && bytes.byteLength > options.maxAttachmentBytes) {
      const canOptimise = !wantsOptimise && policy === 'remove';
      const info: TooLarge = {
        bytes: bytes.byteLength,
        maxBytes: options.maxAttachmentBytes,
        shortfallBytes: bytes.byteLength - options.maxAttachmentBytes,
        canOptimise,
      };

      let fits = false;
      if (canOptimise && options.onTooLarge !== undefined) {
        if ((await options.onTooLarge(image, info)) === 'optimise') {
          await optimise();
          fits = bytes.byteLength <= options.maxAttachmentBytes;
        }
      }

      if (!fits) {
        options.onIngest?.({
          name: image.name,
          policy,
          scrubbed: false,
          recognised: false,
          removedBytes: 0,
          originalBytes: original.byteLength,
          storedBytes: 0,
          tooLarge: { ...info, bytes: bytes.byteLength, shortfallBytes: Math.max(0, bytes.byteLength - options.maxAttachmentBytes) },
          ...(notOptimisedBecause === undefined ? {} : { notOptimisedBecause }),
        });
        continue;
      }
    }

    const stored = await call<CreateAttachmentResponse>(
      options.transport,
      'POST',
      '/attachments',
      {
        mediaType,
        data: base64Of(bytes),
        metadataPolicy: policy,
        storedAs:
          notOptimisedBecause === undefined
            ? options.imageOptimisation.preset
            : 'as-supplied',
        name: image.name,
      },
    );

    options.insert(stored.blobId, image.name);
    options.onIngest?.({
      name: image.name,
      policy: stored.metadata.policy,
      scrubbed: stored.metadata.scrubbed,
      recognised: stored.metadata.recognised,
      removedBytes: stored.metadata.removedBytes,
      originalBytes: original.byteLength,
      storedBytes: stored.byteLength,
      ...(notOptimisedBecause === undefined ? {} : { notOptimisedBecause }),
    });
  }
}

export type AudioIngestOptions = Omit<IngestOptions, 'imageOptimisation' | 'onTooLarge'>;

export async function ingestAudio(files: readonly File[], options: AudioIngestOptions): Promise<void> {
  for (const file of files) {
    const asking: IngestQuestions = { metadata: options.metadataPolicy === 'ask', optimise: false, kind: 'audio' };
    let answers: IngestAnswers = {};
    if (asking.metadata) {
      const answered = (await options.onAsk?.(file, asking)) ?? null;
      if (answered === null) continue;
      answers = answered;
    }
    const policy: 'keep' | 'remove' = answers.metadata ?? (options.metadataPolicy === 'remove' ? 'remove' : 'keep');

    const bytes: Uint8Array<ArrayBuffer> = new Uint8Array(await file.arrayBuffer());
    const limit =
      options.maxAttachmentBytes > 0 ? Math.min(options.maxAttachmentBytes, MAX_UPLOAD_FILE_BYTES) : MAX_UPLOAD_FILE_BYTES;
    if (bytes.byteLength > limit) {
      options.onIngest?.({
        name: file.name,
        policy,
        scrubbed: false,
        recognised: false,
        removedBytes: 0,
        originalBytes: bytes.byteLength,
        storedBytes: 0,
        tooLarge: { bytes: bytes.byteLength, maxBytes: limit, shortfallBytes: bytes.byteLength - limit, canOptimise: false },
        notOptimisedBecause: 'chose-original',
      });
      continue;
    }

    const stored = await call<CreateAttachmentResponse>(options.transport, 'POST', '/attachments', {
      mediaType: /^audio\/[a-z0-9.+-]+$/i.test(file.type) ? file.type : 'application/octet-stream',
      data: base64Of(bytes),
      metadataPolicy: policy,
      storedAs: 'as-supplied',
      name: file.name.replace(/\.[^.]+$/, ''),
    });

    options.insert(stored.blobId, file.name.replace(/\.[^.]+$/, ''));
    options.onIngest?.({
      name: file.name,
      policy: stored.metadata.policy,
      scrubbed: stored.metadata.scrubbed,
      recognised: stored.metadata.recognised,
      removedBytes: stored.metadata.removedBytes,
      originalBytes: bytes.byteLength,
      storedBytes: stored.byteLength,
      notOptimisedBecause: 'chose-original',
    });
  }
}

export async function ingestFiles(
  files: readonly File[],
  options: AudioIngestOptions & {
    readonly source?: { readonly kind: 'web'; readonly address: string } | undefined;
  },
): Promise<void> {
  for (const file of files) {
    const policy: 'keep' | 'remove' = options.metadataPolicy === 'keep' ? 'keep' : 'remove';
    const bytes: Uint8Array<ArrayBuffer> = new Uint8Array(await file.arrayBuffer());
    const limit =
      options.maxAttachmentBytes > 0 ? Math.min(options.maxAttachmentBytes, MAX_UPLOAD_FILE_BYTES) : MAX_UPLOAD_FILE_BYTES;
    if (bytes.byteLength > limit) {
      options.onIngest?.({
        name: file.name,
        policy,
        scrubbed: false,
        recognised: false,
        removedBytes: 0,
        originalBytes: bytes.byteLength,
        storedBytes: 0,
        tooLarge: { bytes: bytes.byteLength, maxBytes: limit, shortfallBytes: bytes.byteLength - limit, canOptimise: false },
        notOptimisedBecause: 'chose-original',
      });
      continue;
    }
    const stored = await call<CreateAttachmentResponse>(options.transport, 'POST', '/attachments', {
      mediaType: /^[a-z]+\/[a-z0-9.+-]+$/i.test(file.type) && !file.type.startsWith('image/') ? file.type : 'application/octet-stream',
      data: base64Of(bytes),
      metadataPolicy: policy,
      storedAs: 'as-supplied',
      name: file.name,
      ...(options.source === undefined ? {} : { source: options.source }),
    });
    options.insert(stored.blobId, file.name);
    options.onIngest?.({
      name: file.name,
      policy: stored.metadata.policy,
      scrubbed: stored.metadata.scrubbed,
      recognised: stored.metadata.recognised,
      removedBytes: stored.metadata.removedBytes,
      originalBytes: bytes.byteLength,
      storedBytes: stored.byteLength,
      notOptimisedBecause: 'chose-original',
    });
  }
}
