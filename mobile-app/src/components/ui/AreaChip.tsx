import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useLocation } from '../../contexts/LocationContext';
import { colors, radii, spacing } from '../../theme';
import type { Area, AreaZone } from '../../types/models';
import { BottomSheet } from './BottomSheet';
import { Icon } from './Icon';
import { Text } from './Text';

const ZONE_ORDER: AreaZone[] = ['Central', 'North', 'East', 'South/West', 'Outskirts'];

export interface AreaChipProps {
  /** 'onDark' for the slate home header, 'onLight' for white screens. */
  tone?: 'onDark' | 'onLight';
  style?: StyleProp<ViewStyle>;
}

/**
 * "Delivering in: Kokar (East) · change" — area used for area-wise prices.
 * Hidden until areas load; unresolved shows a prompt to pick (default prices meanwhile).
 */
export function AreaChip({ tone = 'onLight', style }: AreaChipProps) {
  const { t } = useTranslation('common');
  const { areas, selectedArea, setSelectedArea } = useLocation();
  const [open, setOpen] = useState(false);

  const grouped = useMemo(
    () =>
      ZONE_ORDER.map((zone) => ({ zone, items: areas.filter((a) => a.zone === zone) })).filter((g) => g.items.length > 0),
    [areas],
  );

  if (areas.length === 0) return null;

  const fg = tone === 'onDark' ? colors.textInverse : colors.text;
  const accent = tone === 'onDark' ? colors.secondary : colors.primary;
  const label = selectedArea
    ? t('area.deliveringIn', { area: selectedArea.name, zone: t(`area.zones.${selectedArea.zone}`) })
    : t('area.pickArea');

  const choose = (area: Area | null) => {
    setSelectedArea(area);
    setOpen(false);
  };

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={t('area.areaChipA11y', { label })}
        style={({ pressed }) => [styles.chip, pressed && { opacity: 0.75 }, style]}
      >
        <Icon name="pricetag-outline" size={14} color={accent} />
        <Text variant="caption" weight="bold" style={[styles.flex, { color: fg }]} numberOfLines={1}>
          {label}
        </Text>
        <Text variant="caption" weight="bold" style={{ color: accent }}>
          {t('area.change')}
        </Text>
      </Pressable>

      <BottomSheet
        visible={open}
        onClose={() => setOpen(false)}
        title={t('area.pickerTitle')}
        subtitle={t('area.pickerSubtitle')}
      >
        <AreaRow label={t('area.allRanchi')} selected={!selectedArea} onPress={() => choose(null)} />
        {grouped.map(({ zone, items }) => (
          <View key={zone} style={styles.group}>
            <Text variant="caption" weight="bold" style={styles.zone}>
              {t(`area.zones.${zone}`)}
            </Text>
            {items.map((area) => (
              <AreaRow
                key={area._id}
                label={area.name}
                selected={selectedArea?._id === area._id}
                onPress={() => choose(area)}
              />
            ))}
          </View>
        ))}
      </BottomSheet>
    </>
  );
}

function AreaRow({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}
    >
      <Text weight={selected ? 'bold' : undefined} style={styles.flex}>
        {label}
      </Text>
      {selected && <Icon name="checkmark" size={18} color={colors.primary} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.xs,
    borderRadius: radii.sm,
  },
  flex: { flexShrink: 1, flexGrow: 1 },
  group: { marginTop: spacing.sm },
  zone: { color: colors.textSecondary, textTransform: 'uppercase', marginBottom: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.sm, gap: spacing.sm },
});
