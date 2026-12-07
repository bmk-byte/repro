import React from 'react';
import { useTranslation } from 'react-i18next';
import { Paperclip, Download, Upload } from 'lucide-react';
import { toast } from '../../lib/toast';
import { reportError } from '../../lib/errorReporting';
import { Button, Spinner } from '../../components/ui';
import {
  ALLOWED_EXTENSIONS,
  MAX_FILE_MB,
  attachmentUrl,
  checkAttachment,
  listAttachments,
  uploadAttachment,
  type AttachmentTarget,
  type CoreFile,
} from './files';

export interface FileAttachmentsProps extends AttachmentTarget {
  /** Hide the upload button (e.g. for read-only roles). The database decides either way. */
  readOnly?: boolean;
}

/**
 * Lists and adds attachments for one record. Downloads use one-minute
 * signed links created only when clicked, so no long-lived link is ever
 * stored or shared.
 */
export default function FileAttachments({ readOnly = false, ...target }: FileAttachmentsProps) {
  const { t } = useTranslation('core');
  const [files, setFiles] = React.useState<CoreFile[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [uploading, setUploading] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const { module, organisationId, entityType, entityId } = target;

  const load = React.useCallback(async () => {
    try {
      setFiles(await listAttachments({ module, organisationId, entityType, entityId }));
    } catch (err) {
      reportError(err, { context: 'FileAttachments.load', category: 'DATA' });
    } finally {
      setLoading(false);
    }
  }, [module, organisationId, entityType, entityId]);

  React.useEffect(() => {
    load();
  }, [load]);

  const onPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const problem = checkAttachment(file);
    if (problem) {
      toast.error(t(`files.${problem}`, { size: MAX_FILE_MB }));
      return;
    }
    setUploading(true);
    try {
      await uploadAttachment({ module, organisationId, entityType, entityId }, file);
      toast.success(t('files.uploaded'));
      await load();
    } catch (err) {
      reportError(err, { context: 'FileAttachments.upload', category: 'DATA' });
      toast.error(t('files.failed'));
    } finally {
      setUploading(false);
    }
  };

  const download = async (file: CoreFile) => {
    try {
      window.open(await attachmentUrl(module, file), '_blank', 'noopener,noreferrer');
    } catch (err) {
      reportError(err, { context: 'FileAttachments.download', category: 'DATA' });
      toast.error(t('files.failed'));
    }
  };

  return (
    <section aria-label={t('files.title')} className="space-y-3">
      <div className="flex items-center justify-between gap-4">
        <h4 className="flex items-center gap-2 text-sm font-semibold text-stone-900">
          <Paperclip className="h-4 w-4" aria-hidden="true" />
          {t('files.title')}
        </h4>
        {!readOnly && (
          <>
            <input
              ref={inputRef}
              type="file"
              className="hidden"
              accept={ALLOWED_EXTENSIONS.map((x) => `.${x}`).join(',')}
              onChange={onPick}
            />
            <Button size="sm" variant="outline" loading={uploading} icon={<Upload className="h-4 w-4" />} onClick={() => inputRef.current?.click()}>
              {uploading ? t('files.uploading') : t('files.add')}
            </Button>
          </>
        )}
      </div>
      {loading ? (
        <Spinner size="sm" />
      ) : files.length === 0 ? (
        <p className="text-sm text-stone-500">{t('files.empty')}</p>
      ) : (
        <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200">
          {files.map((f) => (
            <li key={f.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="truncate text-stone-800">{f.file_name}</span>
              <Button size="sm" variant="ghost" icon={<Download className="h-4 w-4" />} onClick={() => download(f)}>
                {t('files.download')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
