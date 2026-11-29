import {
  Controller,
  Post,
  Body,
  Get,
  Param,
  Headers,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { PaymentsService } from './payments.service';
import { CreateOrderDto, VerifyPaymentDto } from './payments.dto';
import { AdminGuard } from '../auth/admin.guard';

@ApiTags('Payments')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post('create-order')
  @ApiOperation({ summary: 'Create Cashfree payment order & session in INR' })
  @ApiResponse({
    status: 200,
    description: 'Order created with Cashfree Order ID and Payment Session ID',
  })
  async createOrder(@Body() dto: CreateOrderDto) {
    return this.paymentsService.createOrder(dto);
  }

  @Post('verify')
  @ApiOperation({ summary: 'Verify Cashfree order & payment status via Cashfree API' })
  @ApiResponse({ status: 200, description: 'Cashfree payment verified' })
  async verifyPayment(@Body() dto: VerifyPaymentDto) {
    return this.paymentsService.verifyPayment(dto);
  }

  @Get(':paymentId/details')
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary: 'Retrieve verified Cashfree payment transaction details (Admin Console)',
  })
  async getPaymentDetails(@Param('paymentId') paymentId: string) {
    return this.paymentsService.getPaymentDetails(paymentId);
  }

  @Post('webhook')
  @ApiOperation({ summary: 'Cashfree payment events webhook listener' })
  async handleWebhook(
    @Req() req: any,
    @Body() body: any,
    @Headers('x-webhook-signature') signature: string,
    @Headers('x-webhook-timestamp') timestamp: string,
  ) {
    const rawBody =
      req?.rawBody ||
      (typeof body === 'string' ? body : JSON.stringify(body || {}));
    return this.paymentsService.handleWebhook(rawBody, body, signature, timestamp);
  }
}
