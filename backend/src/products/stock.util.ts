import { BadRequestException, Logger } from '@nestjs/common';
import { Model } from 'mongoose';
import { ProductDocument } from './product.schema';

export interface RequestedOrderItem {
  id?: string;
  slug?: string;
  name?: string;
  size?: string;
  quantity?: number;
  qty?: number;
  isRecoveryPlaceholder?: boolean;
}

interface AggregatedDemand {
  product: any;
  requestedQty: number;
  requestedSizes: Set<string>;
}

function normalizeLookupSlug(value: string): string {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export async function findMatchingCatalogProduct(
  productModel: Model<ProductDocument>,
  item: RequestedOrderItem,
): Promise<any | null> {
  const rawId = String(item?.id || '').trim();
  const rawSlug = String(item?.slug || '').trim();
  const rawName = String(item?.name || '').trim();

  const orConditions: any[] = [];
  if (rawId) {
    if (/^[0-9a-fA-F]{24}$/.test(rawId)) {
      orConditions.push({ _id: rawId });
    }
    orConditions.push({ id: rawId }, { slug: rawId });
    const idSlug = normalizeLookupSlug(rawId);
    if (idSlug) orConditions.push({ slug: idSlug });
  }
  if (rawSlug) {
    orConditions.push({ slug: rawSlug });
    const cleanSlug = normalizeLookupSlug(rawSlug);
    if (cleanSlug) orConditions.push({ slug: cleanSlug });
  }
  if (rawName) {
    orConditions.push({ name: rawName });
    const nameSlug = normalizeLookupSlug(rawName);
    if (nameSlug) orConditions.push({ slug: nameSlug });
  }

  if (orConditions.length === 0) return null;
  return productModel.findOne({ $or: orConditions }).lean().catch(() => null);
}

export function getEffectiveProductStock(
  productDoc: any,
  _requestedSizes?: Set<string> | string,
): { availableStock: number; isOutOfStock: boolean; reason?: string } {
  if (!productDoc) {
    return { availableStock: 0, isOutOfStock: true, reason: 'Product not found' };
  }

  const rawStock =
    typeof productDoc.stock === 'number' && !isNaN(productDoc.stock)
      ? Math.max(0, Math.floor(productDoc.stock))
      : 50;

  if (rawStock <= 0) {
    return {
      availableStock: 0,
      isOutOfStock: true,
      reason: `"${productDoc.name}" is currently Out of Stock.`,
    };
  }

  return {
    availableStock: rawStock,
    isOutOfStock: false,
  };
}

async function aggregateCatalogDemand(
  productModel: Model<ProductDocument>,
  items: RequestedOrderItem[],
): Promise<Map<string, AggregatedDemand>> {
  const demandMap = new Map<string, AggregatedDemand>();

  for (const item of items || []) {
    if (!item || item.isRecoveryPlaceholder) continue;
    const qty = Math.max(0, Math.floor(Number(item.quantity ?? item.qty ?? 1) || 0));
    if (qty <= 0) continue;

    const matched = await findMatchingCatalogProduct(productModel, item);
    if (!matched || !matched._id) continue;

    const key = matched._id.toString();
    const existing = demandMap.get(key);
    const sizeStr = String(item.size || '').trim();

    if (existing) {
      existing.requestedQty += qty;
      if (sizeStr) existing.requestedSizes.add(sizeStr);
    } else {
      demandMap.set(key, {
        product: matched,
        requestedQty: qty,
        requestedSizes: sizeStr ? new Set([sizeStr]) : new Set<string>(),
      });
    }
  }

  return demandMap;
}

export async function validateOrderItemsStock(
  productModel: Model<ProductDocument> | undefined,
  items: RequestedOrderItem[],
): Promise<void> {
  if (!productModel || !Array.isArray(items) || items.length === 0) return;

  const demandMap = await aggregateCatalogDemand(productModel, items);
  for (const demand of demandMap.values()) {
    const { availableStock, isOutOfStock, reason } = getEffectiveProductStock(
      demand.product,
      demand.requestedSizes,
    );

    if (isOutOfStock || availableStock <= 0) {
      throw new BadRequestException(
        reason || `"${demand.product.name}" is currently Out of Stock.`,
      );
    }

    if (demand.requestedQty > availableStock) {
      throw new BadRequestException(
        `Only ${availableStock} unit${availableStock === 1 ? '' : 's'} of "${demand.product.name}" available in stock (you requested ${demand.requestedQty}).`,
      );
    }
  }
}

export async function deductInventoryForOrder(
  productModel: Model<ProductDocument> | undefined,
  orderModel: Model<any>,
  orderId: any,
  items: RequestedOrderItem[],
  logger?: Logger,
): Promise<boolean> {
  if (!productModel || !orderModel || !orderId || !Array.isArray(items) || items.length === 0) {
    return false;
  }

  // Atomic one-time lock on Order document so webhooks + client verify never double-deduct stock
  const lockDoc = await orderModel
    .findOneAndUpdate(
      { _id: orderId, stockDeducted: { $ne: true } },
      { $set: { stockDeducted: true } },
      { new: false },
    )
    .catch(() => null);

  if (!lockDoc) {
    return false;
  }

  const demandMap = await aggregateCatalogDemand(productModel, items);
  for (const [productId, demand] of demandMap.entries()) {
    const qty = demand.requestedQty;
    if (qty <= 0) continue;

    // Decrement when enough stock exists; clamp to 0 cleanly if an async edge case exhausted stock
    const decremented: any = await productModel
      .findOneAndUpdate(
        { _id: productId, stock: { $gte: qty } },
        { $inc: { stock: -qty } },
        { new: true },
      )
      .lean()
      .catch(() => null);

    if (decremented) {
      const nextStock = Math.max(0, Number(decremented.stock ?? 0));
      if (nextStock <= 0) {
        await productModel
          .updateOne({ _id: productId }, { $set: { stock: 0, inStock: false } })
          .catch(() => undefined);
      } else if (decremented.inStock === false) {
        await productModel
          .updateOne({ _id: productId }, { $set: { inStock: true } })
          .catch(() => undefined);
      }
      logger?.log(
        `Stock deducted: "${demand.product.name}" -${qty} -> ${nextStock} remaining`,
      );
    } else {
      await productModel
        .updateOne({ _id: productId }, { $set: { stock: 0, inStock: false } })
        .catch(() => undefined);
      logger?.warn(
        `Stock clamped to 0 (Out of Stock) after purchase of "${demand.product.name}" (qty=${qty})`,
      );
    }
  }

  return true;
}

export async function restoreInventoryForCancelledOrder(
  productModel: Model<ProductDocument> | undefined,
  orderModel: Model<any>,
  orderId: any,
  items: RequestedOrderItem[],
  logger?: Logger,
): Promise<boolean> {
  if (!productModel || !orderModel || !orderId || !Array.isArray(items) || items.length === 0) {
    return false;
  }

  const lockDoc = await orderModel
    .findOneAndUpdate(
      { _id: orderId, stockDeducted: true, stockRestored: { $ne: true } },
      { $set: { stockRestored: true } },
      { new: false },
    )
    .catch(() => null);

  if (!lockDoc) {
    return false;
  }

  const demandMap = await aggregateCatalogDemand(productModel, items);
  for (const [productId, demand] of demandMap.entries()) {
    const qty = demand.requestedQty;
    if (qty <= 0) continue;

    await productModel
      .findOneAndUpdate(
        { _id: productId },
        { $inc: { stock: qty }, $set: { inStock: true } },
        { new: true },
      )
      .catch(() => undefined);

    logger?.log(`Stock restored on cancellation: "${demand.product.name}" +${qty}`);
  }

  return true;
}
