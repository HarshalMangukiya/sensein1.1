import { Controller, Post, Body, Get, Param, Patch, Query, UseGuards, Logger, Req, Optional } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiQuery } from '@nestjs/swagger';
import { OrdersService } from './orders.service';
import { CreateOrderDto, UpdateAdminVisibilityDto, UpdateOrderDetailsDto } from './orders.dto';
import { AdminGuard } from '../auth/admin.guard';
import { PaymentsService } from '../payments/payments.service';

@ApiTags('Orders')
@Controller(['orders', 'api/orders'])
export class OrdersController {
  private readonly logger = new Logger(OrdersController.name);
  constructor(
    private readonly ordersService: OrdersService,
    @Optional() private readonly paymentsService?: PaymentsService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Place a new luxury order' })
  @ApiResponse({ status: 201, description: 'Order successfully created and stored in MongoDB' })
  async create(@Body() dto: CreateOrderDto) {
    return this.ordersService.create(dto);
  }

  @Get()
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: 'Get all orders from MongoDB with server-side search and filtering (Admin Console)' })
  @ApiQuery({ name: 'search', required: false, description: 'Search term for order ID, customer name, phone, city, or AWB' })
  @ApiQuery({ name: 'status', required: false, description: 'Status filter (ALL, PENDING_CONFIRMATION, CONFIRMED, SHIPPED, DELIVERED, CANCELLED)' })
  @ApiQuery({ name: 'includeHidden', required: false, description: 'Include orders hidden from admin history view' })
  async findAll(
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('includeHidden') includeHidden?: string,
    @Req() req?: any,
  ) {
    await this.paymentsService?.runAutoReconcileIfDue({ timeoutMs: 3500 });
    this.logger.log(`findAll orders called: search="${search || ''}", status="${status || ''}", includeHidden="${includeHidden || 'false'}", origin="${req?.headers?.origin || ''}"`);
    const res = await this.ordersService.findAll({
      search,
      status,
      includeHidden: includeHidden === 'true',
    });
    this.logger.log(`findAll returning ${res.length} orders from MongoDB`);
    return res;
  }

  @Patch('admin-visibility')
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: 'Hide or restore order history in Admin Panel without deleting from database' })
  async updateAdminVisibility(@Body() dto: UpdateAdminVisibilityDto) {
    return this.ordersService.setAdminVisibility(dto.ids, dto.hidden);
  }

  @Get('user/:userIdOrEmail')
  @ApiOperation({ summary: 'Get all orders for a specific user ID or email from MongoDB' })
  async findByUser(@Param('userIdOrEmail') userIdOrEmail: string) {
    if (this.paymentsService) {
      await Promise.race([
        this.paymentsService.syncPendingForUser(userIdOrEmail),
        new Promise<void>((resolve) => setTimeout(resolve, 2500)),
      ]).catch(() => undefined);
    }
    return this.ordersService.findByUser(userIdOrEmail);
  }

  @Get(':idOrNumber/shipment')
  @ApiOperation({ summary: 'Get live Delhivery shipment dossier and tracking timeline for an order' })
  async getShipment(@Param('idOrNumber') idOrNumber: string) {
    return this.ordersService.getShipment(idOrNumber);
  }

  @Get(':idOrNumber')
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: 'Get order details by order ID or Order Number from MongoDB' })
  async findOne(@Param('idOrNumber') idOrNumber: string) {
    return this.ordersService.findOne(idOrNumber);
  }

  @Patch(':idOrNumber/details')
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: 'Update verified customer shipping address and items before dispatch (Admin Console)' })
  async updateDetails(
    @Param('idOrNumber') idOrNumber: string,
    @Body() dto: UpdateOrderDetailsDto,
  ) {
    return this.ordersService.updateOrderDetails(idOrNumber, dto);
  }

  @Patch(':idOrNumber/status')
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: 'Update order status in MongoDB Atlas' })
  async updateStatus(
    @Param('idOrNumber') idOrNumber: string,
    @Body('status') status: string,
  ) {
    return this.ordersService.updateStatus(idOrNumber, status);
  }

  @Post(':idOrNumber/generate-awb')
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: 'Explicitly confirm-check and generate Delhivery AWB ID for an order' })
  async generateAwb(@Param('idOrNumber') idOrNumber: string) {
    return this.ordersService.generateAwb(idOrNumber);
  }
}
