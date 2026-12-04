import { FileUp, Loader2 } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useRef, useState } from 'react';
import { ApiError, api } from '../api';
import { useStore } from '../store';
import { useUi } from '../ui-state';
import { Button, cx } from '../ui';

const MAX_BYTES = 4 * 1024 * 1024;

type Result = { markdown: string; notes: string[] };

function toBase64(buf: ArrayBuffer): string {
  let s = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function nameOf(markdown: string): string {
  return markdown.match(/^name:\s*["']?(.+?)["']?\s*$/m)?.[1]?.trim() ?? '';
}

export function ImportDialog() {
  const open = useUi((s) => s.importOpen);
  const setUi = useUi((s) => s.set);
  const create = useStore((s) => s.createResume);
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [title, setTitle] = useState('');
  const ctl = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const reset = () => {
    ctl.current?.abort();
    setText('');
    setFile(null);
    setBusy(false);
    setError(null);
    setResult(null);
    setTitle('');
  };
  const close = () => {
    setUi({ importOpen: false });
    setTimeout(reset, 150);
  };

  const pick = (f: File | undefined) => {
    if (!f) return;
    const kind = /\.pdf$/i.test(f.name) ? 'pdf' : /\.docx$/i.test(f.name) ? 'docx' : null;
    if (!kind) return setError('Use a PDF or a Word (.docx) file. Older .doc files: save as .docx first, or paste the text.');
    if (f.size > MAX_BYTES) return setError('That file is over 4 MB. A resume should be far smaller. Paste the text instead.');
    setError(null);
    setFile(f);
  };

  const convert = async () => {
    setBusy(true);
    setError(null);
    ctl.current = new AbortController();
    try {
      let body: Parameters<typeof api.aiImport>[0];
      if (file) body = { kind: /\.pdf$/i.test(file.name) ? 'pdf' : 'docx', dataBase64: toBase64(await file.arrayBuffer()) };
      else body = { kind: 'text', text };
      const r = await api.aiImport(body, ctl.current.signal);
      setResult(r);
      setTitle(nameOf(r.markdown) ? `${nameOf(r.markdown)} resume` : 'Imported resume');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError(e instanceof ApiError ? (e.body?.message ?? e.message) : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const ready = !!file || text.trim().length >= 40;

  return (
    <Dialog.Root open={open} onOpenChange={(o) => (o ? setUi({ importOpen: true }) : close())}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade fixed inset-0 z-40 bg-black/30 backdrop-blur-[1px]" />
        <Dialog.Content className="pop fixed top-[10%] left-1/2 z-50 flex max-h-[80vh] w-[600px] max-w-[94vw] -translate-x-1/2 flex-col rounded-card border border-line2 bg-panel p-5 shadow-2xl">
          <Dialog.Title className="font-serif text-[18px] font-medium">Import a resume</Dialog.Title>
          <Dialog.Description className="mt-1 text-[12.5px] text-ink2">
            {result ? 'Check it against your original before you rely on it. Names, dates and numbers are kept as written.' : 'The AI converts it to this app’s format without adding or changing any facts. Your original file is not stored.'}
          </Dialog.Description>

          {!result ? (
            <div className="mt-4 min-h-0 space-y-3 overflow-y-auto">
              <button
                type="button"
                onClick={() => input.current?.click()}
                onDragOver={(e) => (e.preventDefault(), setDrag(true))}
                onDragLeave={() => setDrag(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDrag(false);
                  pick(e.dataTransfer.files[0]);
                }}
                className={cx('flex w-full flex-col items-center gap-1.5 rounded-card border border-dashed px-4 py-6 text-[13px] transition-colors', drag ? 'border-accent bg-accent-soft' : 'border-line2 hover:bg-panel2')}
              >
                <FileUp size={18} className="text-ink3" />
                {file ? <span className="font-medium">{file.name}</span> : <span>Drop a PDF or Word file, or <span className="underline">choose one</span></span>}
              </button>
              <input ref={input} type="file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className="sr-only" aria-label="Choose a resume file" onChange={(e) => pick(e.target.files?.[0])} />
              {!file && (
                <>
                  <p className="text-center text-[11.5px] text-ink3">or paste the text</p>
                  <textarea value={text} onChange={(e) => setText(e.target.value)} rows={8} aria-label="Resume text" placeholder="Paste your resume here" className="scroll-thin w-full resize-y rounded-ctl border border-line2 bg-bg px-2.5 py-2 text-[13px] outline-none placeholder:text-ink3 focus:border-accent" />
                </>
              )}
              {file && (
                <button className="text-[12px] text-ink2 underline" onClick={() => setFile(null)}>
                  Use pasted text instead
                </button>
              )}
              {error && (
                <p role="alert" className="text-[12.5px] text-err">
                  {error}
                </p>
              )}
            </div>
          ) : (
            <div className="mt-4 min-h-0 space-y-3 overflow-y-auto">
              {result.notes.length > 0 && (
                <div className="rounded-ctl border border-warn/40 bg-warn/10 px-3 py-2 text-[12.5px]">
                  <p className="font-medium">Worth a look</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-ink2">
                    {result.notes.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                </div>
              )}
              <pre className="scroll-thin max-h-[260px] overflow-auto rounded-ctl border border-line bg-bg p-3 font-mono text-[11.5px] leading-[1.5] whitespace-pre-wrap">{result.markdown}</pre>
              <label className="block space-y-1 text-[12px] font-medium">
                Name
                <input value={title} onChange={(e) => setTitle(e.target.value)} className="h-8 w-full rounded-ctl border border-line2 bg-bg px-2 text-[13px] font-normal outline-none focus:border-accent" />
              </label>
            </div>
          )}

          <div className="mt-5 flex items-center justify-end gap-2">
            {busy && <span className="mr-auto flex items-center gap-2 text-[12.5px] text-ink2" role="status"><Loader2 size={14} className="animate-spin" /> Reading your resume. This can take up to a minute.</span>}
            {result ? (
              <>
                <Button variant="ghost" onClick={() => setResult(null)}>
                  Back
                </Button>
                <Button
                  variant="primary"
                  disabled={!title.trim()}
                  onClick={async () => {
                    await create({ title: title.trim(), markdown: result.markdown });
                    close();
                  }}
                >
                  Open as new resume
                </Button>
              </>
            ) : (
              <>
                <Button variant="ghost" onClick={close}>
                  Cancel
                </Button>
                <Button variant="primary" disabled={!ready || busy} onClick={() => void convert()}>
                  Convert
                </Button>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
