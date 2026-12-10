/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import {
  BadRequestException,
  Controller,
  Get,
  Post,
  Body,
  Param,
  Delete,
  UseGuards,
  Patch,
  Put,
  HttpCode,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { UserService } from './user.service';
import { CreateUserDto } from './dto/create-user.dto';
import { ValidationPipe, UsePipes } from '@nestjs/common';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth/jwt-auth.guard';
import { Req } from '@nestjs/common';
import type { AuthRequest } from './interface/auth-request';
import { TimezoneDto } from './dto/update-timezone.dto';
import { UpdateUserSettingsDto } from './dto/update-settings.dto';
import { UpdateUsernameDto } from './dto/update-username.dto';
import {
  AvatarCropDto,
  SetStatusDto,
  UpdateBioDto,
} from './dto/update-profile.dto';
import { MAX_UPLOAD_BYTES } from 'src/images/image-guard';

// Multer stops reading at 8 MB; everything else (real type, pixel limits,
// corrupt files, NSFW) is checked in ImagePipelineService.
const imageUpload = () =>
  FileInterceptor('image', {
    storage: memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 8 },
  });
const avatarUpload = imageUpload();
const backgroundUpload = imageUpload();

@Controller('user')
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  }),
)
export class UserController {
  constructor(private readonly userService: UserService) {}

  @Post()
  create(@Body() createUserDto: CreateUserDto) {
    return this.userService.create(createUserDto);
  }

  @Get('check-email')
  async checkEmail(@Query('email') email?: string) {
    if (!email?.trim()) {
      throw new BadRequestException('email is required');
    }
    return {
      available: await this.userService.isEmailAvailable(email),
    };
  }

  @Get('check-username')
  async checkUsername(@Query('username') username?: string) {
    if (!username?.trim()) {
      throw new BadRequestException('username is required');
    }
    return {
      available: await this.userService.isUsernameAvailable(username),
    };
  }

  @UseGuards(JwtAuthGuard)
  @Get('profile')
  getProfile(@Req() req: AuthRequest) {
    return this.userService.findOne(String(req.user.sub));
  }

  @UseGuards(JwtAuthGuard)
  @Post('avatar')
  @UseInterceptors(avatarUpload)
  async uploadAvatar(
    @Req() req: AuthRequest,
    @Body() body: AvatarCropDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException('Image file is required');
    const crop =
      body.crop_x != null &&
      body.crop_y != null &&
      body.crop_w != null &&
      body.crop_h != null
        ? { x: body.crop_x, y: body.crop_y, w: body.crop_w, h: body.crop_h }
        : undefined;
    return this.userService.updateAvatar(String(req.user.sub), file, crop);
  }

  /** Called when a photo/banner picker opens; loads the NSFW model early. */
  @UseGuards(JwtAuthGuard)
  @Post('images/warm')
  @HttpCode(204)
  warmImageChecks() {
    this.userService.warmImageChecks();
  }

  @UseGuards(JwtAuthGuard)
  @Post('background')
  @UseInterceptors(backgroundUpload)
  async uploadBackground(
    @Req() req: AuthRequest,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException('Image file is required');
    return this.userService.updateBackground(String(req.user.sub), file);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('background')
  removeBackground(@Req() req: AuthRequest) {
    return this.userService.removeBackground(String(req.user.sub));
  }

  @UseGuards(JwtAuthGuard)
  @Patch('bio')
  updateBio(@Req() req: AuthRequest, @Body() dto: UpdateBioDto) {
    return this.userService.updateBio(String(req.user.sub), dto.bio);
  }

  @UseGuards(JwtAuthGuard)
  @Put('status')
  setStatus(@Req() req: AuthRequest, @Body() dto: SetStatusDto) {
    return this.userService.setStatus(
      String(req.user.sub),
      dto.text,
      dto.emoji,
      dto.duration,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Delete('status')
  clearStatus(@Req() req: AuthRequest) {
    return this.userService.clearStatus(String(req.user.sub));
  }

  @Get()
  @UseGuards(JwtAuthGuard)
  findAll() {
    return this.userService.findAll();
  }

  @HttpCode(201)
  @UseGuards(JwtAuthGuard)
  @Patch('timezone')
  updateTimezone(@Req() req: any, @Body() dto: TimezoneDto) {
    return this.userService.updateTimezone(String(req.user.sub), dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('username')
  updateUsername(@Req() req: AuthRequest, @Body() dto: UpdateUsernameDto) {
    return this.userService.updateUsername(String(req.user.sub), dto.username);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('settings')
  updatePreferences(@Req() req: any, @Body() dto: UpdateUserSettingsDto) {
    return this.userService.updatePreferences(String(req.user.sub), dto);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard)
  findOne(@Param('id') id: string) {
    return this.userService.findOne(id);
  }

  @UseGuards(JwtAuthGuard)
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.userService.remove(+id);
  }
}
