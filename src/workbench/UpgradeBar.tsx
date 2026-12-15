import { Icon } from '@/components/Icon.tsx'
import { useI18n } from '@/i18n/context.tsx'

/** The bar over the page of a snapshot whose offline scripts are not the ones the viewer carries. */
export function UpgradeBar({ onUpgrade }: { onUpgrade: () => void }) {
  const { t } = useI18n()
  return (
    <div role="region" aria-label={t('upgrade.title')} className="shrink-0 border-b border-group-border bg-widget text-[13px] text-fg">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5">
        <Icon name="info" className="shrink-0 text-[16px]" />
        <span className="min-w-0 flex-1">{t('upgrade.bar')}</span>
        <button type="button" onClick={onUpgrade} className="h-[24px] rounded-sm bg-button px-3 text-button-fg hover:bg-button-hover">
          {t('menu.upgrade')}
        </button>
      </div>
    </div>
  )
}
