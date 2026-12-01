import {
  Injectable,
  BadRequestException,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as crypto from 'crypto';
import { CreateOrderDto, VerifyPaymentDto } from './payments.dto';
import { Order, OrderDocument } from '../orders/order.schema';

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly apiVersion = '2023-08-01';

  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
  ) {
    const { appId, secretKey, env } = this.getCashfreeConfig();
    if (appId && secretKey) {
      this.logger.log(`Cashfree ${env} gateway configured for App ID: ${appId}`);
    } else {
      this.logger.warn(
        'Cashfree credentials (CASHFREE_APP_ID / CASHFREE_SECRET_KEY) are not configured in environment.',
      );
    }
  }

  private getCashfreeConfig() {
    const appId = (
      process.env.CASHFREE_APP_ID ||
      process.env.CASHFREE_CLIENT_ID ||
      ''
    ).trim();
    const secretKey = (
      process.env.CASHFREE_SECRET_KEY ||
      process.env.CASHFREE_CLIENT_SECRET ||
      ''
    ).trim();
    const envRaw = (process.env.CASHFREE_ENV || '').trim().toLowerCase();
    const env: 'production' | 'sandbox' =
      envRaw === 'sandbox'
        ? 'sandbox'
        : envRaw === 'production' || secretKey.startsWith('cfsk_ma_prod_')
        ? 'production'
        : 'sandbox';
    const baseUrl =
      env === 'production'
        ? 'https://api.cashfree.com/pg'
        : 'https://sandbox.cashfree.com/pg';

    return { appId, secretKey, env, baseUrl };
  }

  private async cashfreeRequest<T = any>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    const { appId, secretKey, baseUrl } = this.getCashfreeConfig();
    if (!appId || !secretKey) {
      this.logger.error(
        'Missing Cashfree backend env vars. Set CASHFREE_APP_ID and CASHFREE_SECRET_KEY in Vercel/server Environment Variables.',
      );
      throw new InternalServerErrorException(
        'Cashfree payment gateway credentials (CASHFREE_APP_ID / CASHFREE_SECRET_KEY) are not configured on the backend server.',
      );
    }

    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        'x-api-version': this.apiVersion,
        'x-client-id': appId,
        'x-client-secret': secretKey,
        ...(init.headers || {}),
      },
    });

    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg =
        data?.message || data?.error?.message || `Cashfree API error (${res.status})`;
      this.logger.error(`Cashfree API failure [${path}]: ${msg}`);
      throw new BadRequestException(msg);
    }

    return data as T;
  }

  async createOrder(dto: CreateOrderDto) {
    const { env } = this.getCashfreeConfig();
    const orderAmount = Number(Number(dto.amount).toFixed(2));
    const orderCurrency = (dto.currency || 'INR').toUpperCase();
    const orderId = `SEN_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    const rawCustomerId = String(
      dto.customerId ||
        dto.notes?.userId ||
        dto.customerEmail ||
        dto.notes?.email ||
        `cust_${Date.now()}`,
    )
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 45);

    const customerName = String(
      dto.customerName || dto.notes?.customerName || 'SENSEIN Customer',
    )
      .trim()
      .slice(0, 100);

    const customerEmail = String(
      dto.customerEmail || dto.notes?.email || 'senseinindia2024@gmail.com',
    ).trim();

    const phoneDigits = String(
      dto.customerPhone || dto.notes?.phone || '',
    ).replace(/\D/g, '');
    const customerPhone =
      phoneDigits.length >= 10 ? phoneDigits.slice(-10) : '9811022334';

    const frontendUrl = (process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');
    const backendUrl = (process.env.BACKEND_URL || '').trim().replace(/\/+$/, '');

    const returnUrl =
      dto.returnUrl && dto.returnUrl.startsWith('https://')
        ? dto.returnUrl
        : frontendUrl.startsWith('https://')
        ? `${frontendUrl}/checkout?cf_order_id={order_id}`
        : undefined;

    const notifyUrl = backendUrl.startsWith('https://')
      ? `${backendUrl}/payments/webhook`
      : undefined;

    const orderMeta: Record<string, string> = {};
    if (returnUrl) orderMeta.return_url = returnUrl;
    if (notifyUrl) orderMeta.notify_url = notifyUrl;

    const payload: Record<string, any> = {
      order_id: orderId,
      order_amount: orderAmount,
      order_currency: orderCurrency,
      customer_details: {
        customer_id: rawCustomerId || `cust_${Date.now()}`,
        customer_name: customerName || 'SENSEIN Customer',
        customer_email: customerEmail,
        customer_phone: customerPhone,
      },
      order_note: dto.receipt || 'SENSEIN PROFESSIONAL Order',
    };

    if (Object.keys(orderMeta).length > 0) {
      payload.order_meta = orderMeta;
    }

    const data = await this.cashfreeRequest<any>('/orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    return {
      success: true,
      environment: env,
      orderId: data.order_id,
      cfOrderId: data.cf_order_id,
      paymentSessionId: data.payment_session_id,
      orderStatus: data.order_status,
      order: data,
    };
  }

  async verifyPayment(dto: VerifyPaymentDto) {
    const cleanOrderId = (dto.order_id || '').trim();
    if (!cleanOrderId) {
      throw new BadRequestException('Cashfree order_id is required.');
    }

    const [orderData, paymentsData] = await Promise.all([
      this.cashfreeRequest<any>(`/orders/${encodeURIComponent(cleanOrderId)}`, {
        method: 'GET',
      }),
      this.cashfreeRequest<any>(
        `/orders/${encodeURIComponent(cleanOrderId)}/payments`,
        { method: 'GET' },
      ).catch(() => []),
    ]);

    const paymentsList = Array.isArray(paymentsData) ? paymentsData : [];
    const successPayment = paymentsList.find(
      (p: any) => String(p?.payment_status || '').toUpperCase() === 'SUCCESS',
    );
    const latestPayment = successPayment || paymentsList[0];

    const isPaid =
      String(orderData?.order_status || '').toUpperCase() === 'PAID' ||
      Boolean(successPayment);

    if (!isPaid) {
      const reason =
        latestPayment?.payment_message ||
        `Payment not completed (status: ${orderData?.order_status || 'PENDING'})`;
      throw new BadRequestException(reason);
    }

    const cfPaymentId = String(
      successPayment?.cf_payment_id ||
        dto.cf_payment_id ||
        orderData?.cf_order_id ||
        cleanOrderId,
    );

    try {
      await this.orderModel.findOneAndUpdate(
        {
          $or: [
            { cashfreeOrderId: cleanOrderId },
            { cashfreePaymentId: cfPaymentId },
          ],
        },
        {
          paymentStatus: 'PAID',
          cashfreeOrderId: cleanOrderId,
          cashfreePaymentId: cfPaymentId,
        },
      );
    } catch (e: any) {
      this.logger.warn(`Could not update order paymentStatus: ${e.message}`);
    }

    return {
      success: true,
      verified: true,
      message: 'Payment verified successfully. Order received and pending admin confirmation.',
      orderId: cleanOrderId,
      cfOrderId: orderData?.cf_order_id,
      paymentId: cfPaymentId,
      orderStatus: orderData?.order_status || 'PAID',
      paymentMethod: successPayment?.payment_group || 'cashfree',
      amount: orderData?.order_amount,
      currency: orderData?.order_currency || 'INR',
      verifiedAt: new Date().toISOString(),
    };
  }

  async getPaymentDetails(orderOrPaymentId: string): Promise<any> {
    const cleanId = (orderOrPaymentId || '').trim();
    if (!cleanId) {
      throw new BadRequestException('Order or payment reference ID is required.');
    }

    try {
      const payments = await this.cashfreeRequest<any[]>(
        `/orders/${encodeURIComponent(cleanId)}/payments`,
        { method: 'GET' },
      );
      const list = Array.isArray(payments) ? payments : [];
      const chosen =
        list.find((p) => p?.payment_status === 'SUCCESS') || list[0];
      if (chosen) {
        return {
          success: true,
          payment: {
            id: String(chosen.cf_payment_id || cleanId),
            orderId: chosen.order_id || cleanId,
            amount: chosen.payment_amount,
            currency: chosen.payment_currency || 'INR',
            status: chosen.payment_status,
            method: chosen.payment_group || 'prepaid',
            bankReference: chosen.bank_reference,
            createdAt: chosen.payment_time,
          },
        };
      }
    } catch (err: any) {
      this.logger.warn(`Cashfree payment fetch notice for ${cleanId}: ${err.message}`);
    }

    const dbOrder = await this.orderModel
      .findOne({
        $or: [{ cashfreePaymentId: cleanId }, { cashfreeOrderId: cleanId }],
      })
      .lean();

    return {
      success: true,
      payment: {
        id: cleanId,
        orderId: dbOrder?.cashfreeOrderId || cleanId,
        amount: dbOrder?.total,
        currency: 'INR',
        status: dbOrder?.paymentStatus || 'UNKNOWN',
        method: dbOrder?.paymentMethod || 'prepaid',
      },
    };
  }

  async handleWebhook(
    rawBody: string,
    payload: any,
    signature: string,
    timestamp: string,
  ): Promise<any> {
    const { secretKey } = this.getCashfreeConfig();
    if (!secretKey) {
      throw new InternalServerErrorException('Cashfree secret key not configured.');
    }

    if (!signature || !timestamp || !rawBody) {
      throw new BadRequestException('Missing Cashfree webhook signature headers or body');
    }

    const signedPayload = `${timestamp}${rawBody}`;
    const expectedSignature = crypto
      .createHmac('sha256', secretKey)
      .update(signedPayload)
      .digest('base64');

    const sigBuf = Buffer.from(signature);
    const expBuf = Buffer.from(expectedSignature);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      this.logger.warn('Cashfree webhook signature mismatch.');
      throw new BadRequestException('Invalid webhook signature');
    }

    const eventType = payload?.type || payload?.event;
    this.logger.log(`Received Cashfree webhook event: ${eventType}`);

    const orderId = payload?.data?.order?.order_id;
    const payment = payload?.data?.payment;
    const cfPaymentId = payment?.cf_payment_id ? String(payment.cf_payment_id) : undefined;
    const paymentStatus = String(payment?.payment_status || '').toUpperCase();

    if (
      eventType === 'PAYMENT_SUCCESS_WEBHOOK' ||
      paymentStatus === 'SUCCESS'
    ) {
      if (orderId) {
        await this.orderModel.findOneAndUpdate(
          {
            $or: [
              { cashfreeOrderId: orderId },
              ...(cfPaymentId ? [{ cashfreePaymentId: cfPaymentId }] : []),
            ],
          },
          {
            paymentStatus: 'PAID',
            cashfreeOrderId: orderId,
            ...(cfPaymentId ? { cashfreePaymentId: cfPaymentId } : {}),
          },
        );
        this.logger.log(`Order with Cashfree orderId ${orderId} marked as PAID via webhook`);
      }
    } else if (
      eventType === 'PAYMENT_FAILED_WEBHOOK' ||
      paymentStatus === 'FAILED'
    ) {
      if (orderId) {
        await this.orderModel.findOneAndUpdate(
          { cashfreeOrderId: orderId },
          { paymentStatus: 'FAILED' },
        );
      }
    }

    return { received: true };
  }
}
