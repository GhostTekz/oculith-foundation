import { For } from 'solid-js';
import Dialog from './Dialog.jsx';
import { closeDialog } from '../stores/dialogStore.js';
import { useTranslation } from '../../i18n/useTranslation.js';

function PropRow(props) {
  return (
    <div class="doc-props-row">
      <span class="doc-props-label">{props.label}</span>
      <span class="doc-props-value">{props.value}</span>
    </div>
  );
}

export default function DocPropertiesDialog(props) {
  const { t } = useTranslation('dialogs');
  const { t: tCommon } = useTranslation('common');

  const d = props.data;

  const close = () => closeDialog('doc-properties');

  return (
    <Dialog
      title={t('docProperties.title')}
      overlayClass="doc-props-overlay"
      dialogClass="doc-props-dialog"
      bodyClass="doc-props-content"
      footerClass="doc-props-footer"
      onClose={close}
      footer={<button class="pref-btn pref-btn-primary" onClick={close}>{tCommon('close')}</button>}
    >
      <div class="doc-props-section">
        <h3>{t('docProperties.file')}</h3>
        <PropRow label={t('docProperties.fileName')} value={d.fileName} />
        <PropRow label={t('docProperties.filePath')} value={d.filePath} />
        <PropRow label={t('docProperties.fileSize')} value={d.fileSize} />
      </div>
      <div class="doc-props-section">
        <h3>{t('docProperties.document')}</h3>
        <PropRow label={t('docProperties.docTitle')} value={d.title} />
        <PropRow label={t('docProperties.author')} value={d.author} />
        <PropRow label={t('docProperties.subject')} value={d.subject} />
        <PropRow label={t('docProperties.keywords')} value={d.keywords} />
        <PropRow label={t('docProperties.creator')} value={d.creator} />
        <PropRow label={t('docProperties.producer')} value={d.producer} />
      </div>
      <div class="doc-props-section">
        <h3>{t('docProperties.pdfInfo')}</h3>
        <PropRow label={t('docProperties.pdfVersion')} value={d.pdfVersion} />
        <PropRow label={t('docProperties.pageCount')} value={d.pageCount} />
        <PropRow label={t('docProperties.pageSize')} value={d.pageSize} />
        <PropRow label={t('docProperties.creationDate')} value={d.created} />
        <PropRow label={t('docProperties.modifiedDate')} value={d.modified} />
      </div>
    </Dialog>
  );
}
