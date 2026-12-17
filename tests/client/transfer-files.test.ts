// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { decodeTransferExportQuery } from '../../src/shared/transfer-routes.js';
import { createBrowserTransferPort, newTransferProgressId, parseUploadResponse, type UploadRequest } from '../../src/client/settings/boards/transfer-files.js';
import { isTerminalProgress, progressFraction } from '../../src/client/settings/boards/transfer-progress.js';
import { fakeTransferPort } from './transfer-support.js';

describe('upload answer', () => {
  it('reads the created upload', () => {
    expect(parseUploadResponse(200, '{"uploadId":"up-1","bytes":12}')).toEqual({ uploadId: 'up-1', bytes: 12 });
  });

  it('keeps the host refusal verbatim', () => {
    const text = JSON.stringify({ code: 'TRANSFER_PREVIOUS_FORMAT', message: 'This is a previous workflow export, which is no longer supported.' });
    expect(() => parseUploadResponse(400, text)).toThrowError(expect.objectContaining({ code: 'TRANSFER_PREVIOUS_FORMAT', message: 'This is a previous workflow export, which is no longer supported.' }));
  });

  it('reports an unreadable answer with its status', () => {
    expect(() => parseUploadResponse(502, '<html>bad gateway</html>')).toThrowError(expect.objectContaining({ code: 'TRANSFER_UPLOAD_FAILED' }));
  });
});

describe('progress helpers', () => {
  it('computes a fraction and treats an unknown total as unknown', () => {
    expect(progressFraction({ done: 1, total: 4 })).toBe(0.25);
    expect(progressFraction({ done: 9, total: 4 })).toBe(1);
    expect(progressFraction({ done: 0, total: 0 })).toBeNull();
  });

  it('ends at finished and failed only', () => {
    expect(isTerminalProgress({ phase: 'writing', done: 1, total: 2 })).toBe(false);
    expect(isTerminalProgress({ phase: 'finished', done: 2, total: 2 })).toBe(true);
    expect(isTerminalProgress({ phase: 'failed', done: 1, total: 2 })).toBe(true);
    expect(isTerminalProgress(null)).toBe(false);
  });

  it('names each export with a progress identifier the host route accepts', () => {
    const params = new URLSearchParams({ boards: 'b:config', progressId: newTransferProgressId() });
    expect(decodeTransferExportQuery(params).ok).toBe(true);
    expect(newTransferProgressId()).not.toBe(newTransferProgressId());
  });
});

describe('fake transfer port', () => {
  it('records a download and answers a choose', async () => {
    const port = fakeTransferPort({ chosen: { name: 'hub.zip', size: 3 } });
    port.startDownload('api/kanban/hub-export?x=1', 'out.zip');
    expect(port.downloads).toEqual([{ url: 'api/kanban/hub-export?x=1', fileName: 'out.zip' }]);
    expect(await port.chooseFile()).toEqual({ name: 'hub.zip', size: 3 });
    expect(port.chooseCalls).toBe(1);
  });

  it('reports a cancelled selection as null', async () => {
    expect(await fakeTransferPort().chooseFile()).toBeNull();
  });
});

/** A request double that records what the adapter does and lets a test drive the events. */
function fakeRequest() {
  const request = {
    method: '', url: '', headers: {} as Record<string, string>, body: undefined as unknown,
    upload: { onprogress: null as UploadRequest['upload']['onprogress'] },
    onload: null as (() => void) | null, onerror: null as (() => void) | null, onabort: null as (() => void) | null,
    status: 0, responseText: '',
    open(method: string, url: string) { request.method = method; request.url = url; },
    setRequestHeader(name: string, value: string) { request.headers[name] = value; },
    send(body: Blob) { request.body = body; },
  };
  return request;
}

describe('browser transfer port', () => {
  it('starts a download through an anchor the browser saves and removes it again', () => {
    const port = createBrowserTransferPort();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.getAttribute('href')).toBe('api/kanban/hub-export?boards=b%3Aconfig');
      expect(this.download).toBe('hub.zip');
      expect(document.body.contains(this)).toBe(true);
    });
    try { port.startDownload('api/kanban/hub-export?boards=b%3Aconfig', 'hub.zip'); expect(click).toHaveBeenCalledTimes(1); }
    finally { click.mockRestore(); }
    expect(document.querySelector('a[download]')).toBeNull();
  });

  it('streams the chosen file as the request body and reports progress', async () => {
    const request = fakeRequest();
    const port = createBrowserTransferPort({ createRequest: () => request });
    const file = new File([new Uint8Array(10)], 'hub.zip');
    const seen: Array<{ sent: number; total: number }> = [];
    const done = port.upload(file, progress => seen.push(progress));
    expect(request.method).toBe('POST');
    expect(request.url).toBe('api/kanban/hub-import');
    expect(request.body).toBe(file);
    request.upload.onprogress?.({ loaded: 4, total: 10, lengthComputable: true });
    request.upload.onprogress?.({ loaded: 0, total: 0, lengthComputable: false });
    request.status = 200; request.responseText = '{"uploadId":"up-2","bytes":10}';
    request.onload?.();
    await expect(done).resolves.toEqual({ uploadId: 'up-2', bytes: 10 });
    expect(seen).toEqual([{ sent: 4, total: 10 }]);
  });

  it('rejects with the host refusal', async () => {
    const request = fakeRequest();
    const port = createBrowserTransferPort({ createRequest: () => request });
    const done = port.upload(new File([new Uint8Array(1)], 'old.gz'), () => undefined);
    request.status = 400; request.responseText = JSON.stringify({ code: 'TRANSFER_PREVIOUS_FORMAT', message: 'Previous format.' });
    request.onload?.();
    await expect(done).rejects.toMatchObject({ code: 'TRANSFER_PREVIOUS_FORMAT', message: 'Previous format.' });
  });

  it('rejects a network failure with an actionable problem', async () => {
    const request = fakeRequest();
    const port = createBrowserTransferPort({ createRequest: () => request });
    const done = port.upload(new File([new Uint8Array(1)], 'a.zip'), () => undefined);
    request.onerror?.();
    await expect(done).rejects.toMatchObject({ code: 'TRANSFER_UPLOAD_FAILED' });
  });

  it('refuses a file the browser cannot stream', async () => {
    const port = createBrowserTransferPort({ createRequest: () => fakeRequest() });
    await expect(port.upload({ name: 'x.zip', size: 1 }, () => undefined)).rejects.toMatchObject({ code: 'TRANSFER_FILE_UNREADABLE' });
  });

  it('resolves the chosen file from the hidden input and null on cancel', async () => {
    const port = createBrowserTransferPort();
    const original = document.createElement.bind(document);
    const file = new File([new Uint8Array(2)], 'hub.zip');
    let mode: 'choose' | 'cancel' = 'choose';
    const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const element = original(tag);
      if (tag === 'input') {
        Object.defineProperty(element, 'files', { value: [file], configurable: true });
        Object.defineProperty(element, 'click', { value: () => { element.dispatchEvent(new Event(mode === 'choose' ? 'change' : 'cancel')); }, configurable: true });
      }
      return element;
    });
    try {
      expect(await port.chooseFile()).toBe(file);
      mode = 'cancel';
      expect(await port.chooseFile()).toBeNull();
    } finally { spy.mockRestore(); }
    expect(document.querySelector('input[type=file]')).toBeNull();
  });
});
