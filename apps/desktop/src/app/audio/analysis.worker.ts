/**
 * Analysis worker: runs the practice-engine StreamAnalyzer off the main thread.
 * Protocol: AnalysisWorkerRequest in, AnalysisWorkerResponse out (libs/practice-engine types.ts).
 *
 * StreamAnalyzer is imported from its source file (not the package root) so this bundle only
 * contains the DSP code — the package root also re-exports alphaTab-based modules, and alphaTab
 * installs its own worker message handlers when it is evaluated inside a worker.
 */
// eslint-disable-next-line @nx/enforce-module-boundaries -- deep import keeps alphaTab out of the worker
import { StreamAnalyzer } from '../../../../../libs/practice-engine/src/lib/dsp/analyzer';
import type {
  AnalysisWorkerRequest,
  AnalysisWorkerResponse,
  AnalyzerEvent,
} from '@riffstreak/practice-engine';

/** The subset of DedicatedWorkerGlobalScope we use (the app compiles against the DOM lib). */
interface AnalysisWorkerScope {
  onmessage: ((event: MessageEvent<AnalysisWorkerRequest>) => void) | null;
  postMessage(message: AnalysisWorkerResponse): void;
}

const scope = self as unknown as AnalysisWorkerScope;
let analyzer: StreamAnalyzer | null = null;
let reportedMissingInit = false;

function post(message: AnalysisWorkerResponse): void {
  scope.postMessage(message);
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function handle(request: AnalysisWorkerRequest): void {
  switch (request.type) {
    case 'init': {
      analyzer = new StreamAnalyzer(request.options);
      reportedMissingInit = false;
      post({ type: 'ready' });
      return;
    }
    case 'audio': {
      if (!analyzer) {
        if (!reportedMissingInit) {
          reportedMissingInit = true;
          post({ type: 'error', message: 'Analyzer received audio before init.' });
        }
        return;
      }
      const events: AnalyzerEvent[] = analyzer.push(request.samples, request.startFrame);
      if (events.length > 0) {
        post({ type: 'events', events });
      }
      return;
    }
    case 'reset': {
      analyzer?.reset();
      return;
    }
  }
}

scope.onmessage = (event: MessageEvent<AnalysisWorkerRequest>) => {
  try {
    handle(event.data);
  } catch (err) {
    post({ type: 'error', message: `Audio analysis failed: ${describe(err)}` });
  }
};
