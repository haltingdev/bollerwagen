/** The rich editor with its bar for links and images, for the page itself and for the form */
import { ImagePlus, Images, Link2, Loader2 } from 'lucide-react';
import { lazy, Suspense, useRef, useState } from 'react';
import { ErrorText, Loading } from '../../components/ui';
import { uploadFile } from '../../lib/files';
import { ToolButton, ToolPopover } from './MarkdownEditor';
import type { RichHandle, WikiImage } from './RichEditor';
import { MediaPicker } from './WikiMedia';
import { useWikiActions } from './queries';

const RichEditor = lazy(() => import('./RichEditor'));

/** Puts an image on a page and gives its address; the page has to exist */
export function useWikiImages(pageId: number | undefined) {
  const { addImage } = useWikiActions();
  const add = async (fileId: number): Promise<WikiImage> => {
    const image = await addImage.mutateAsync({ id: pageId!, fileId });
    return { src: `/api/files/${image.id}?inline=1`, alt: image.name.replace(/[[\]]/g, '') };
  };
  return { add, upload: async (file: File) => add((await uploadFile(file)).id) };
}

export function RichField({
  pageId,
  initial,
  onChange,
  onReady,
  onSave,
  point,
}: {
  /** without a page (not saved yet) there are no images */
  pageId?: number;
  initial: string;
  onChange: () => void;
  onReady: (handle: RichHandle) => void;
  onSave: () => void;
  point?: { x: number; y: number };
}) {
  const images = useWikiImages(pageId);
  const handle = useRef<RichHandle | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function run(work: () => Promise<WikiImage>): Promise<WikiImage | null> {
    setUploading(true);
    setError(null);
    try {
      return await work();
    } catch (e) {
      setError(e);
      return null;
    } finally {
      setUploading(false);
    }
  }
  const insert = async (work: () => Promise<WikiImage>) => {
    const image = await run(work);
    if (image) handle.current?.insertImage(image);
  };

  return (
    <div>
      <div className="mb-4 flex items-center gap-0.5 border-b border-slate-100 pb-2" role="toolbar" aria-label="Einfügen">
        <ToolButton icon={Link2} label="Verweis einfügen" onClick={() => handle.current?.openLinks()} />
        {pageId !== undefined && (
          <>
            <ToolButton icon={uploading ? Loader2 : ImagePlus} label={uploading ? 'Bild wird hochgeladen …' : 'Bild hochladen'} onClick={() => input.current?.click()} disabled={uploading} />
            <input
              ref={input}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void insert(() => images.upload(file));
              }}
            />
            <ToolPopover icon={Images} label="Bild aus der Mediathek">
              {(close) => (
                <MediaPicker
                  onPick={(m) => {
                    close();
                    void insert(() => images.add(m.id));
                  }}
                />
              )}
            </ToolPopover>
          </>
        )}
      </div>
      <ErrorText error={error} />
      <Suspense fallback={<Loading />}>
        <RichEditor
          initial={initial}
          onChange={onChange}
          onSave={onSave}
          onReady={(h) => {
            handle.current = h;
            onReady(h);
          }}
          {...(pageId === undefined ? {} : { onImageFile: (f: File) => run(() => images.upload(f)), onChooseImage: () => input.current?.click() })}
          {...(point ? { point } : {})}
        />
      </Suspense>
    </div>
  );
}
