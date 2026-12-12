import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { useLocation } from '../../contexts/LocationContext';
import { groupAreasByZone } from '../../services/areaParams';

/** Modal listing Ranchi areas grouped by zone. */
export const AreaPickerModal = ({ onClose }) => {
  const { t } = useTranslation('location');
  const { areas, area, setManualArea } = useLocation();

  const pick = (a) => {
    setManualArea(a);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/40" onClick={onClose}>
      <div
        className="bg-white w-full sm:max-w-md max-h-[80vh] rounded-t-2xl sm:rounded-2xl shadow-xl flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <h2 className="font-semibold text-gray-900">{t('area.pickTitle')}</h2>
          <button onClick={onClose} aria-label={t('close')} className="p-1 text-gray-500 hover:text-gray-800">
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>
        <div className="overflow-y-auto px-4 py-3 space-y-4">
          {areas.length === 0 && <p className="text-sm text-gray-500">{t('area.none')}</p>}
          {groupAreasByZone(areas).map(({ zone, areas: list }) => (
            <div key={zone}>
              <div className="text-xs font-semibold uppercase text-gray-500 mb-2">{t('area.zone', { zone })}</div>
              <div className="flex flex-wrap gap-2">
                {list.map(a => (
                  <button
                    key={a._id}
                    onClick={() => pick(a)}
                    className={`px-3 py-1.5 rounded-full text-sm border ${
                      area?._id === a._id
                        ? 'bg-primary-600 text-white border-primary-600'
                        : 'border-gray-300 text-gray-800 hover:bg-gray-50'
                    }`}
                  >
                    {a.name}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        {area && (
          <div className="px-4 py-3 border-t">
            <button onClick={() => pick(null)} className="text-sm text-gray-600 hover:text-gray-900 underline">
              {t('area.useDefault')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

/** "Delivering in: Kokar (East) · change" chip; hidden when no areas exist. */
const AreaChip = ({ className = '' }) => {
  const { t } = useTranslation('location');
  const { areas, area } = useLocation();
  const [open, setOpen] = useState(false);

  if (!areas.length) return null;

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className={`inline-flex items-center gap-1 text-xs sm:text-sm text-gray-700 hover:text-primary-700 ${className}`}
      >
        {area?.name ? (
          <span>
            {t('area.deliveringIn')}{' '}
            <span className="font-semibold">{area.zone ? `${area.name} (${area.zone})` : area.name}</span>
          </span>
        ) : (
          <span>{t('area.select')}</span>
        )}
        <span className="text-primary-600 underline">· {t('area.change')}</span>
      </button>
      {open && <AreaPickerModal onClose={() => setOpen(false)} />}
    </>
  );
};

export default AreaChip;
