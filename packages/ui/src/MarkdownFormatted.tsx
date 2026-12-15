import { useEffect, useRef, useState, type ReactNode } from 'react';

import { isWebLink } from './LinkQuestion.js';
import { drawTex } from './math.js';

type Json = Record<string, unknown>;

const attrsOf = (node: Json): Json => (node['attrs'] as Json | undefined) ?? {};
const str = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const childrenOf = (node: Json): Json[] => (Array.isArray(node['content']) ? (node['content'] as Json[]) : []);

function wordsOf(node: Json): string {
  if (typeof node['text'] === 'string') return node['text'];
  return childrenOf(node).map(wordsOf).join(' ');
}

function Tex({ tex, display }: { tex: string; display: boolean }) {
  const box = useRef<HTMLElement | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (box.current !== null) setFailed(drawTex(tex, box.current, display) !== null);
  }, [tex, display]);
  if (failed) return <code>{display ? `$$${tex}$$` : `$${tex}$`}</code>;
  return display ? <div ref={(el) => void (box.current = el)} className="md-math" /> : <span ref={(el) => void (box.current = el)} />;
}

function Named({ what, name }: { what: string; name: string | null }) {
  return (
    <span className="md-named">
      {what}
      {name !== null && `: ${name}`}
    </span>
  );
}

interface Draw {
  readonly onLink: (href: string) => void;
}

function inline(node: Json, key: string, draw: Draw): ReactNode {
  const a = attrsOf(node);
  switch (node['type']) {
    case 'text': {
      let out: ReactNode = String(node['text'] ?? '');
      const marks = Array.isArray(node['marks']) ? (node['marks'] as Json[]) : [];
      for (const mark of marks) {
        switch (mark['type']) {
          case 'bold':
            out = <strong>{out}</strong>;
            break;
          case 'italic':
            out = <em>{out}</em>;
            break;
          case 'strike':
            out = <s>{out}</s>;
            break;
          case 'highlight':
            out = <mark>{out}</mark>;
            break;
          case 'underline':
            out = <u>{out}</u>;
            break;
          case 'superscript':
            out = <sup>{out}</sup>;
            break;
          case 'subscript':
            out = <sub>{out}</sub>;
            break;
          case 'code':
            out = <code>{out}</code>;
            break;
          case 'link': {
            const href = str(attrsOf(mark)['href']);
            out =
              href !== null && isWebLink(href) ? (
                <button type="button" className="link md-link" title={href} onClick={() => draw.onLink(href)}>
                  {out}
                </button>
              ) : (
                <span className="md-link-words" title={href ?? undefined}>
                  {out}
                </span>
              );
            break;
          }
        }
      }
      return <span key={key}>{out}</span>;
    }
    case 'hardBreak':
      return <br key={key} />;
    case 'mathInline':
      return <Tex key={key} tex={String(a['tex'] ?? '')} display={false} />;
    case 'wikiLink':
      return (
        <span key={key} className="md-link-words" title={`[[${String(a['target'] ?? '')}]]`}>
          {str(a['label']) ?? str(a['target']) ?? ''}
        </span>
      );
    case 'wrenmiLink':
      return <Named key={key} what="Link" name={str(a['label'])} />;
    case 'attachmentImage':
      return <Named key={key} what="Picture" name={str(a['alt'])} />;
    case 'attachmentAudio':
      return <Named key={key} what="Recording" name={str(a['name'])} />;
    case 'attachmentFile':
      return <Named key={key} what="File" name={str(a['name'])} />;
    case 'webPicture':
      return (
        <span key={key} className="md-named" title={str(a['alt']) ?? undefined}>
          Picture at {String(a['src'] ?? '')}
        </span>
      );
    default:
      return <span key={key}>{wordsOf(node)}</span>;
  }
}

function inlines(node: Json, draw: Draw): ReactNode[] {
  return childrenOf(node).map((child, i) => inline(child, String(i), draw));
}

function block(node: Json, key: string, draw: Draw): ReactNode {
  const a = attrsOf(node);
  const blocks = (): ReactNode[] => childrenOf(node).map((child, i) => block(child, String(i), draw));
  switch (node['type']) {
    case 'paragraph':
      return <p key={key}>{inlines(node, draw)}</p>;
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(a['level']) || 1));
      const Tag = `h${String(level)}` as 'h1';
      return <Tag key={key}>{inlines(node, draw)}</Tag>;
    }
    case 'blockquote':
      return <blockquote key={key}>{blocks()}</blockquote>;
    case 'bulletList':
      return <ul key={key}>{blocks()}</ul>;
    case 'orderedList':
      return (
        <ol key={key} start={Number(a['start']) || 1}>
          {blocks()}
        </ol>
      );
    case 'listItem':
      return <li key={key}>{blocks()}</li>;
    case 'taskList':
      return (
        <ul key={key} className="md-tasks">
          {blocks()}
        </ul>
      );
    case 'taskItem':
      return (
        <li key={key}>
          <input type="checkbox" checked={a['checked'] === true} disabled aria-label={a['checked'] === true ? 'Done' : 'Not done'} />
          <div>{blocks()}</div>
        </li>
      );
    case 'codeBlock':
      return (
        <pre key={key} className="md-code">
          <code>{wordsOf(node)}</code>
        </pre>
      );
    case 'keptAsWritten':
      return (
        <pre key={key} className="md-kept" title="Kept as written">
          {wordsOf(node)}
        </pre>
      );
    case 'horizontalRule':
      return <hr key={key} />;
    case 'table':
      return (
        <table key={key}>
          <tbody>{blocks()}</tbody>
        </table>
      );
    case 'tableRow':
      return <tr key={key}>{blocks()}</tr>;
    case 'tableHeader':
    case 'tableCell': {
      const Cell = node['type'] === 'tableHeader' ? 'th' : 'td';
      const align = str(a['align']);
      return (
        <Cell key={key} style={align === 'left' || align === 'center' || align === 'right' ? { textAlign: align } : undefined}>
          {childrenOf(node).map((child, i) => inlines(child, draw).map((n, j) => <span key={`${String(i)}-${String(j)}`}>{n}</span>))}
        </Cell>
      );
    }
    case 'callout':
      return (
        <aside key={key} className="md-callout">
          <p className="md-callout-title">{str(a['title']) ?? str(a['kind']) ?? ''}</p>
          {blocks()}
        </aside>
      );
    case 'mathBlock':
      return <Tex key={key} tex={String(a['tex'] ?? '')} display />;
    case 'entryEmbed':
      return (
        <p key={key}>
          <Named what="Embedded entry" name={null} />
        </p>
      );
    default:
      return <p key={key}>{wordsOf(node)}</p>;
  }
}

export function MarkdownFormatted({
  content,
  frontMatter,
  label,
  onLink,
}: {
  readonly content: readonly Json[];
  readonly frontMatter: string | null;
  readonly label: string;
  readonly onLink: (href: string) => void;
}) {
  const draw: Draw = { onLink };
  return (
    <div className="md-formatted" aria-label={label} tabIndex={0}>
      {frontMatter !== null && (
        <pre className="md-front-matter" title="Front matter">
          {frontMatter}
        </pre>
      )}
      {content.map((node, i) => block(node, String(i), draw))}
    </div>
  );
}
