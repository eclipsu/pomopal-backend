import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

/** Date range (inclusive, calendar days) that never counts against streaks. */
@Entity('streak_pauses')
export class StreakPause {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'date' })
  start_date: string;

  @Column({ type: 'date' })
  end_date: string;

  @Column({ type: 'varchar', length: 200, default: '' })
  reason: string;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;
}
