// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsPage } from './settings-page';
import { AudioInputProvider } from '../audio/audio-input-context';

// The real panel renders alphaTab, which needs a real browser (not jsdom).
vi.mock('../practice/calibration-panel', () => ({
  CalibrationPanel: ({
    onDone,
    onCancel,
  }: {
    onDone?: (latencyMs: number) => void;
    onCancel?: () => void;
  }): React.ReactElement => (
    <div>
      calibration-panel
      <button type="button" onClick={() => onDone?.(42)}>
        mock-save
      </button>
      <button type="button" onClick={onCancel}>
        mock-cancel
      </button>
    </div>
  ),
}));

const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

let container: HTMLDivElement;
let root: Root;

async function renderSettings(): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <React.StrictMode>
        <AudioInputProvider>
          <SettingsPage />
        </AudioInputProvider>
      </React.StrictMode>
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(document.body.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === text
  );
  if (!button) {
    throw new Error(`button "${text}" not found`);
  }
  return button;
}

describe('SettingsPage', () => {
  beforeEach(() => {
    actEnv.IS_REACT_ACT_ENVIRONMENT = true;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('renders the toolbar and the input, latency and about sections', async () => {
    await renderSettings();
    const html = container.innerHTML;
    expect(container.querySelector('header[data-tauri-drag-region] h1')?.textContent).toBe(
      'Settings'
    );
    expect(html).toContain('Audio Interface');
    expect(html).toContain('Microphone');
    expect(html).toContain('Input 1');
    expect(html).toContain('Using RiffStreak with Logic Pro');
    expect(html).toContain('Latency');
    expect(html).toContain('Calibrate…');
    expect(html).toContain('0.1.0');
    // jsdom has no audio capture: the error is shown with a Retry action.
    expect(html).toContain('audio capture is not available');
    expect(buttonByText('Retry')).toBeTruthy();
    // The calibration flow lives in a sheet that is closed by default.
    expect(document.body.innerHTML).not.toContain('calibration-panel');
  });

  it('switches the input source with the segmented control', async () => {
    await renderSettings();
    const mic = container.querySelector<HTMLButtonElement>(
      '[aria-label="Input source"] [role="radio"][aria-checked="true"]'
    );
    expect(mic?.textContent).toContain('Microphone');
    act(() => buttonByText('Audio Interface').click());
    const selected = container.querySelector<HTMLButtonElement>(
      '[aria-label="Input source"] [role="radio"][aria-checked="true"]'
    );
    expect(selected?.textContent).toContain('Audio Interface');
    expect(container.innerHTML).toContain('audio interface or DI');
  });

  it('opens the calibration sheet and closes it after saving', async () => {
    await renderSettings();
    act(() => buttonByText('Calibrate…').click());
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(
      'calibration-panel'
    );

    act(() => buttonByText('mock-cancel').click());
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    act(() => buttonByText('Calibrate…').click());
    act(() => buttonByText('mock-save').click());
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(container.innerHTML).toContain('Calibration saved: 42 ms.');
  });
});
