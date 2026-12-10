import { Test, TestingModule } from '@nestjs/testing';
import { LeaderboardController } from './leaderboard.controller';
import { LeaderboardService } from './leaderboard.service';
import { BadgesService } from '../badges/badges.service';

describe('LeaderboardController', () => {
  let controller: LeaderboardController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [LeaderboardController],
      providers: [
        {
          provide: LeaderboardService,
          useValue: {
            getFriendLeaderboard: jest.fn(),
            getGlobalWeekLeaderboard: jest.fn().mockResolvedValue([]),
            getGlobalAllTimeLeaderboard: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: BadgesService,
          useValue: { attach: jest.fn((rows: unknown[]) => rows) },
        },
      ],
    }).compile();

    controller = module.get<LeaderboardController>(LeaderboardController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
