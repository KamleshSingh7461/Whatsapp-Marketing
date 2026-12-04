import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Role } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { AuthenticatedUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { BotEngineService } from './bot-engine.service';
import { LeadsService } from './leads.service';

@Controller('whatsapp')
@UseGuards(JwtAuthGuard, RolesGuard)
export class LeadsController {
  constructor(
    private readonly leads: LeadsService,
    private readonly botEngine: BotEngineService,
  ) {}

  @Get('leads')
  @Roles(Role.ADMIN, Role.MARKETER, Role.AGENT, Role.VIEWER)
  listLeads(
    @Query() query: Record<string, string | undefined>,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.leads.listLeads(query, user);
  }

  @Get('leads/reports')
  @Roles(Role.ADMIN, Role.MARKETER, Role.VIEWER)
  getReports(@Query('days') days?: string) {
    return this.leads.getReports(days);
  }

  @Get('leads/:id')
  @Roles(Role.ADMIN, Role.MARKETER, Role.AGENT, Role.VIEWER)
  getLeadDetail(@Param('id') id: string) {
    return this.leads.getLeadDetail(id);
  }

  @Patch('leads/:id')
  @Roles(Role.ADMIN, Role.MARKETER, Role.AGENT)
  updateLead(
    @Param('id') id: string,
    @Body() body: any,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.leads.updateLead(id, body, user);
  }

  @Post('leads/:id/reply')
  @Roles(Role.ADMIN, Role.MARKETER, Role.AGENT)
  replyToLead(
    @Param('id') id: string,
    @Body() body: { text: string },
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.leads.replyToLead(id, body?.text, user);
  }

  @Post('assign')
  @Roles(Role.ADMIN, Role.MARKETER)
  assignLead(
    @Body() body: { leadId: string; userId?: string | null; department?: string },
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.leads.assignLead(body, user);
  }

  @Get('conversations/:id')
  @Roles(Role.ADMIN, Role.MARKETER, Role.AGENT, Role.VIEWER)
  getConversation(@Param('id') id: string) {
    return this.leads.getConversationDetail(id);
  }

  @Post('conversations/:id/handover')
  @Roles(Role.ADMIN, Role.MARKETER, Role.AGENT)
  handoverConversation(
    @Param('id') id: string,
    @Body() body: { department?: string; reason?: string },
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.leads.handoverConversation(id, body || {}, user);
  }

  @Post('conversations/:id/resume-bot')
  @Roles(Role.ADMIN, Role.MARKETER, Role.AGENT)
  resumeBot(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.leads.resumeBotConversation(id, user);
  }

  @Post('conversations/:id/start-bot')
  @Roles(Role.ADMIN, Role.MARKETER, Role.AGENT)
  startBotFlow(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.leads.startBotFlow(id, user);
  }

  @Get('automation-config')
  @Roles(Role.ADMIN, Role.MARKETER, Role.AGENT, Role.VIEWER)
  getAutomationConfig() {
    return this.leads.getAutomationConfig();
  }

  @Patch('automation-config')
  @Roles(Role.ADMIN, Role.MARKETER)
  updateAutomationConfig(@Body() body: any) {
    return this.leads.updateAutomationConfig(body);
  }

  @Get('automation-logs')
  @Roles(Role.ADMIN, Role.MARKETER)
  getAutomationLogs(@Query('limit') limit?: string) {
    return this.leads.getAutomationLogs(limit);
  }

  @Post('simulate-bot')
  @Roles(Role.ADMIN, Role.MARKETER)
  simulateBot(
    @Body()
    body: {
      phone: string;
      text?: string;
      interactiveId?: string;
      interactiveTitle?: string;
      reset?: boolean;
    },
  ) {
    return this.botEngine.simulateInbound(body);
  }
}
