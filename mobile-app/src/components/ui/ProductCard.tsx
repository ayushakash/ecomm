import { useNavigation } from '@react-navigation/native';
import React, { memo } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useCart } from '../../contexts/CartContext';
import { useAddToCart } from '../../hooks/useAddToCart';
import type { RootNavigation } from '../../navigation/types';
import { colors, radii, shadows, spacing } from '../../theme';
import type { Product } from '../../types/models';
import { bestTier, getBulkTier, lowestTierPrice, nextTier, sortedTiers, tierUnitPrice } from '../../utils/bulkPricing';
import { getDiscountPercent, getStartingPrice } from '../../utils/pricing';
import { Badge } from './Badge';
import { Button } from './Button';
import { Icon } from './Icon';
import { Image } from './Image';
import { PriceText } from './PriceText';
import { QuantityStepper } from './QuantityStepper';
import { Skeleton } from './Skeleton';
import { Text } from './Text';
import { useTranslation } from 'react-i18next';


export interface ProductCardProps {
  product: Product;
  /** Fixed width for horizontal rails; omit in grids (fills column). */
  width?: number;
  /** Default: navigate to ProductDetail. */
  onPress?: (product: Product) => void;
  /** First-row images load with high priority. */
  priority?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * Grid product tile. Port of client/src/components/products/ProductCard.js:
 * low-stock / out-of-stock states, MRP discount, "From ₹x" for variants,
 * ADD → inline stepper for simple products, "Options" for variant products.
 * `product.price` is the server display price (already GST-adjusted per platform mode) — never re-add GST.
 */
function ProductCardBase({ product, width, onPress, priority = false, style }: ProductCardProps) {
  const navigation = useNavigation<RootNavigation>();
  const { getCartItem, updateQuantity } = useCart();
  const addToCart = useAddToCart();
  const { t } = useTranslation('common');

  const variantCount = product.variants?.length ?? 0;
  const hasVariants = variantCount > 0;
  const stock = product.totalStock ?? product.stock ?? 0;
  const outOfStock = stock <= 0;
  const cartItem = hasVariants ? undefined : getCartItem(product._id);
  const price = getStartingPrice(product);
  const discount = hasVariants ? 0 : getDiscountPercent(product.price, product.mrp);
  const mode = product.bulkMode ?? 'flat';
  const tiers = sortedTiers(product.bulkTiers, mode);
  const hasTiers = tiers.length > 0;
  const tier = bestTier(tiers, mode);
  const qty = cartItem?.quantity ?? 0;
  const unitWord = product.unit ? t(`product.units.${product.unit}`, { defaultValue: product.unit }) : '';
  const shownTiers = tiers.slice(-3);
  const appliedTier = hasVariants ? null : getBulkTier(tiers, qty, mode);
  const upcoming = nextTier(tiers, qty, mode);
  const inr = (n: number) => n.toLocaleString('en-IN');
  const qtyUnitPrice = tierUnitPrice(price, appliedTier, mode);
  /** Variant products: per-tier discount text; single products: the final ₹ price. */
  const tierText = (tr: (typeof tiers)[number]): string => {
    if (!hasVariants) return `₹${inr(tierUnitPrice(price, tr, mode))}`;
    if (mode === 'percent') return t('product.tierOffPercent', { percent: tr.discountPercent ?? 0 });
    if (mode === 'perSize') return t('product.tierFrom', { price: inr(lowestTierPrice(tr) ?? 0) });
    return t('product.tierOff', { amount: inr(tr.discountPerUnit ?? 0), unit: unitWord });
  };
  let ribbon = '';
  if (tier) {
    if (!hasVariants) ribbon = t('product.bulkRibbon', { off: inr(price - tierUnitPrice(price, tier, mode)) });
    else if (mode === 'percent') ribbon = t('product.bulkRibbonPercent', { percent: tier.discountPercent ?? 0 });
    else if (mode === 'perSize') ribbon = t('product.bulkRibbonPlain');
    else ribbon = t('product.bulkRibbon', { off: inr(tier.discountPerUnit ?? 0) });
  }
  const setQty = (next: number) => {
    const clamped = Math.min(Math.max(next, 0), stock);
    if (cartItem) updateQuantity(cartItem.cartKey, clamped);
    else if (clamped > 0) addToCart(product, clamped);
  };
  const onTier = (minQty: number) => (hasVariants ? open() : setQty(minQty));
  // Compact one-line tier strip when the card is narrow (or explicitly a small rail card).
  const compactTiers = !!width && width < 170;
  const open = () =>
    onPress ? onPress(product) : navigation.navigate('ProductDetail', { productId: product._id, product });

  return (
    <Pressable
      onPress={open}
      accessibilityRole="button"
      accessibilityLabel={product.name}
      style={({ pressed }) => [styles.card, width ? { width } : styles.flex, pressed && styles.pressed, style]}
    >
      <View style={styles.imageWrap}>
        <Image
          uri={product.images?.[0]}
          style={styles.image}
          priority={priority ? 'high' : 'normal'}
          recyclingKey={product._id}
          accessibilityLabel={product.name}
        />
        {hasTiers && !!tier && (
          <View style={[styles.ribbon, styles.topLeft]}>
            <Text variant="micro" weight="extrabold" style={styles.ribbonText} numberOfLines={1}>
              {ribbon}
            </Text>
          </View>
        )}
        {discount > 0 && (
          <Badge label={t('product.off', { discount })} tone="success" solid style={hasTiers ? styles.topRight : styles.topLeft} />
        )}
        {!outOfStock && stock <= 10 && (
          <Badge label={t('product.onlyLeft', { count: stock })} tone="brand" solid style={discount > 0 ? styles.bottomLeft : styles.topLeft} />
        )}
        {outOfStock && (
          <View style={styles.oosOverlay}>
            <Badge label={t('product.outOfStockBadge')} tone="danger" solid size="md" />
          </View>
        )}
      </View>

      <View style={styles.body}>
        <Text variant="bodySm" weight="bold" numberOfLines={2} style={styles.name}>
          {product.name}
        </Text>
        {hasVariants ? (
          <Text variant="caption" color="secondaryDark" weight="semibold">
            {t('product.sizes', { count: variantCount })}
          </Text>
        ) : (
          <Text variant="caption" color="textMuted" numberOfLines={1}>
            {product.unit ? t('product.perUnit', { unit: hasTiers ? unitWord : product.unit }) : ' '}
          </Text>
        )}
        <PriceText
          amount={price}
          mrp={hasVariants ? undefined : product.mrp}
          prefix={hasVariants ? t('product.from') : undefined}
          unit={product.unit}
          size="md"
          hideDiscount
          style={styles.price}
        />

        {hasTiers && (
          <View style={styles.tierBox}>
            <Text variant="micro" color="successDark" weight="extrabold">
              {t('product.buyMorePayLess')}
            </Text>
            {compactTiers ? (
              <Text variant="micro" color="successDark" weight="bold" numberOfLines={2}>
                {shownTiers
                  .map((tr) => `${tr.minQty}+ ${tierText(tr)}`)
                  .join(' · ')}
              </Text>
            ) : (
              <View style={styles.tierRow}>
                {shownTiers.map((tr) => {
                  const active = appliedTier?.minQty === tr.minQty;
                  return (
                    <Pressable
                      key={tr.minQty}
                      onPress={() => onTier(tr.minQty)}
                      disabled={outOfStock}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      style={({ pressed }) => [styles.tierCell, active && styles.tierCellActive, pressed && styles.pressed]}
                    >
                      <Text variant="micro" color="textMuted" weight="semibold" numberOfLines={1}>
                        {`${tr.minQty}+ ${unitWord}`}
                      </Text>
                      <Text variant="caption" color="successDark" weight="extrabold" numberOfLines={1}>
                        {tierText(tr)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}
          </View>
        )}

        <View style={styles.cta}>
          {outOfStock ? (
            <Button title={t('product.outOfStock')} variant="outline" size="sm" fullWidth disabled />
          ) : hasVariants ? (
            <Button title={t('actions.options')} variant="outline" size="sm" rightIcon="chevron-forward" fullWidth onPress={open} />
          ) : hasTiers ? (
            <View style={styles.tierCta}>
              {cartItem ? (
                <View style={styles.stepperRow}>
                  <QuantityStepper
                    size="sm"
                    boxed
                    value={cartItem.quantity}
                    max={stock}
                    onChange={(next) => updateQuantity(cartItem.cartKey, next)}
                    style={styles.flex}
                  />
                  <Icon name="pencil" size={14} color="textMuted" />
                </View>
              ) : (
                <Button title={t('actions.add')} variant="secondary" size="sm" fullWidth onPress={() => addToCart(product)} />
              )}
              <View style={styles.chips}>
                {[10, 25, 50].map((n) => (
                  <Pressable
                    key={n}
                    onPress={() => setQty(qty + n)}
                    disabled={qty >= stock}
                    accessibilityRole="button"
                    accessibilityLabel={t('product.addQty', { qty: n })}
                    style={({ pressed }) => [styles.chip, pressed && styles.pressed, qty >= stock && styles.disabled]}
                  >
                    <Text variant="caption" weight="extrabold" color="text">
                      +{n}
                    </Text>
                  </Pressable>
                ))}
              </View>
              {qty > 1 && (
                <View style={[styles.result, appliedTier && styles.resultOn]}>
                  <Text variant="micro" color={appliedTier ? 'successDark' : 'textMuted'} weight="bold">
                    {appliedTier ? t('product.tierApplied') : ''}₹{inr(qtyUnitPrice)} × {qty}
                  </Text>
                  <Text variant="bodySm" color="text" weight="extrabold">
                    = ₹{inr(qtyUnitPrice * qty)}
                  </Text>
                  {!!appliedTier && (
                    <Text variant="micro" color="successDark" weight="bold">
                      {t('product.saving', { amount: inr((price - qtyUnitPrice) * qty) })}
                    </Text>
                  )}
                  {!!upcoming && (
                    <Pressable onPress={() => onTier(upcoming.minQty)} hitSlop={4} accessibilityRole="button">
                      <Text variant="micro" color="secondaryDark" weight="bold">
                        {t('product.moreFor', {
                          qty: upcoming.minQty - qty,
                          price: inr(tierUnitPrice(price, upcoming, mode)),
                          unit: unitWord,
                        })}
                      </Text>
                    </Pressable>
                  )}
                </View>
              )}
            </View>
          ) : cartItem ? (
            <QuantityStepper
              size="sm"
              value={cartItem.quantity}
              max={stock}
              onChange={(next) => updateQuantity(cartItem.cartKey, next)}
            />
          ) : (
            <Button title={t('actions.add')} variant="secondary" size="sm" fullWidth onPress={() => addToCart(product)} />
          )}
        </View>
      </View>
    </Pressable>
  );
}

export const ProductCard = memo(ProductCardBase);

/** Loading placeholder matching ProductCard dimensions. */
export function ProductCardSkeleton({ width, style }: { width?: number; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.card, width ? { width } : styles.flex, style]}>
      <View style={styles.image}>
        <Skeleton width="100%" height="100%" radius={0} />
      </View>
      <View style={[styles.body, { gap: spacing.sm }]}>
        <Skeleton height={12} />
        <Skeleton height={12} width="70%" />
        <Skeleton height={16} width="45%" />
        <Skeleton height={34} radius={radii.sm + 2} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
    ...shadows.sm,
  },
  pressed: { opacity: 0.92 },
  imageWrap: { position: 'relative' },
  image: { width: '100%', aspectRatio: 1 },
  topLeft: { position: 'absolute', top: spacing.sm, left: spacing.sm },
  bottomLeft: { position: 'absolute', bottom: spacing.sm, left: spacing.sm },
  oosOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(15,23,42,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { padding: spacing.sm + 2, gap: 2, flex: 1 },
  name: { minHeight: 36 },
  price: { marginTop: spacing.xs },
  flexShrink: { flexShrink: 1 },
  topRight: { position: 'absolute', top: spacing.sm, right: spacing.sm },
  ribbon: {
    backgroundColor: colors.success,
    paddingHorizontal: spacing.sm - 2,
    paddingVertical: 3,
    borderRadius: radii.sm,
    maxWidth: '75%',
  },
  ribbonText: { color: '#fff' },
  tierBox: {
    marginTop: spacing.xs,
    padding: spacing.xs + 2,
    gap: 4,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.success,
    backgroundColor: colors.successSoft,
  },
  tierRow: { flexDirection: 'column', gap: 4 },
  tierCell: {
    minHeight: 34,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
    paddingHorizontal: spacing.xs + 2,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.success,
    backgroundColor: colors.surface,
  },
  tierCellActive: { borderWidth: 2.5, borderColor: colors.successDark },
  tierCta: { gap: spacing.xs + 2 },
  result: {
    gap: 1,
    padding: spacing.xs + 2,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  resultOn: { backgroundColor: colors.successSoft, borderColor: colors.success },
  stepperRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  chips: { flexDirection: 'row', gap: 6 },
  chip: {
    flex: 1,
    minHeight: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  disabled: { opacity: 0.4 },
  cta: { marginTop: 'auto', paddingTop: spacing.sm },
});
