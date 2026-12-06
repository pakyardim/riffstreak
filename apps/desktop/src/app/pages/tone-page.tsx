import React, { useCallback, useEffect, useState } from 'react';
import { IconButton, Toolbar } from '@riffstreak/ui-shared';
import { LoaderCircle, RefreshCw } from 'lucide-react';

/**
 * Gitar Tonu (logic-mcp) inside RiffStreak: the Tauri app starts its local server at launch
 * (src-tauri/src/tone.rs) and this page shows its UI. Tone chat, saved tones with their guitar
 * settings, song downloads and tone comparison all live there.
 */
export const TONE_URL = 'http://127.0.0.1:4848';

type Status = 'waiting' | 'ready' | 'down';

/** True once the Gitar Tonu server answers (an opaque no-cors response is enough). */
async function serverUp(): Promise<boolean> {
  try {
    await fetch(`${TONE_URL}/api/state`, { mode: 'no-cors', cache: 'no-store' });
    return true;
  } catch {
    return false;
  }
}

export const TonePage: React.FC<{ active?: boolean }> = ({ active = true }) => {
  const [status, setStatus] = useState<Status>('waiting');
  const [frameKey, setFrameKey] = useState(0);

  const probe = useCallback(async () => {
    setStatus('waiting');
    // The server needs a moment after the app starts.
    for (let i = 0; i < 40; i++) {
      if (await serverUp()) {
        setStatus('ready');
        return;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    setStatus('down');
  }, []);

  useEffect(() => {
    void probe();
  }, [probe]);

  const reload = useCallback(() => {
    setFrameKey((k) => k + 1);
    void probe();
  }, [probe]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar
        title="Guitar Tone"
        subtitle="Logic Pro tones, guitar settings, songs"
        trailing={
          <IconButton label="Reload Guitar Tone" icon={<RefreshCw />} onClick={reload} />
        }
      />
      <div className="relative min-h-0 flex-1">
        {status === 'ready' ? (
          <iframe
            key={frameKey}
            title="Gitar Tonu"
            src={TONE_URL}
            className="absolute inset-0 size-full border-0 bg-transparent"
            tabIndex={active ? 0 : -1}
          />
        ) : (
          <div className="grid h-full place-items-center p-8 text-center text-secondary">
            {status === 'waiting' ? (
              <p className="flex items-center gap-2 text-body">
                <LoaderCircle className="size-4 animate-spin" aria-hidden />
                Starting Guitar Tone…
              </p>
            ) : (
              <div className="max-w-[440px] space-y-2 text-body">
                <p className="text-label">Guitar Tone did not start.</p>
                <p>
                  Run <code>./install.sh</code> in the <code>logic-mcp</code> folder once, then
                  reopen RiffStreak. The log is in <code>/tmp/gitar-tonu.log</code>.
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
