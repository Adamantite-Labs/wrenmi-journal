import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOG = join(root, 'build', 'test-failures.jsonl');

const MESSAGE_BYTES = 4000;
const STACK_FRAMES = 8;

function write(record) {
  try {
    mkdirSync(dirname(LOG), { recursive: true });
    appendFileSync(LOG, `${JSON.stringify(record)}\n`, 'utf8');
  } catch { /* ignored */ }
}

function trim(text) {
  if (typeof text !== 'string') return undefined;
  return text.length > MESSAGE_BYTES ? `${text.slice(0, MESSAGE_BYTES)}…` : text;
}

function frames(stack) {
  if (typeof stack !== 'string') return undefined;
  return stack.split('\n').slice(0, STACK_FRAMES).join('\n');
}

export default class FailureLog {
  #runId = '';
  #started = 0;
  #failures = 0;

  onInit() {
    this.#runId = `${new Date().toISOString()}-${Math.random().toString(16).slice(2, 8)}`;
    this.#started = Date.now();
    this.#failures = 0;
  }

  onTestCaseResult(testCase) {
    try {
      const result = testCase.result();
      if (result.state !== 'failed') return;
      this.#failures += 1;

      const first = result.errors?.[0];
      write({
        kind: 'failure',
        at: new Date().toISOString(),
        run: this.#runId,
        module: relative(root, testCase.module.moduleId),
        test: testCase.fullName,
        durationMs: testCase.diagnostic()?.duration,
        error: first === undefined ? undefined : {
          name: first.name,
          message: trim(first.message),
          stack: frames(first.stack),
        },
        errorCount: result.errors?.length ?? 0,
      });
    } catch { /* ignored */ }
  }

  onTestRunEnd(testModules, unhandledErrors, reason) {
    try {
      let tests = 0;
      let failed = 0;
      for (const module of testModules ?? []) {
        for (const test of module.children.allTests()) {
          tests += 1;
          if (test.result().state === 'failed') failed += 1;
        }
      }
      write({
        kind: 'run',
        at: new Date().toISOString(),
        run: this.#runId,
        reason,
        modules: testModules?.length ?? 0,
        tests,
        failed,
        failuresSeen: this.#failures,
        unhandledErrors: unhandledErrors?.length ?? 0,
        durationMs: Date.now() - this.#started,
      });
    } catch { /* ignored */ }
  }
}
