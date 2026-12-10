import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  OneToOne,
  JoinColumn,
} from 'typeorm';
import { User } from './user.entity';

@Entity('streaks')
export class Streak {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @OneToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn()
  user: User;

  @Column({ default: 0 })
  current_streak: number;

  @Column({ default: 0 })
  longest_streak: number;

  @Column({ type: 'date', nullable: true })
  last_active_date?: string; // YYYY-MM-DD

  /** Held streak freezes; each covers one missed day beyond grace. */
  @Column({ type: 'int', default: 0 })
  freezes: number;

  /** Active days toward the next earned freeze. */
  @Column({ type: 'int', default: 0 })
  freeze_progress: number;

  /** Days covered by spent freezes (YYYY-MM-DD), newest last. */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  frozen_dates: string[];

  /** Count lost when a recent break reset the streak; repairable for a few days. */
  @Column({ type: 'int', default: 0 })
  lost_streak: number;

  @Column({ type: 'date', nullable: true })
  lost_on?: string | null;

  @Column({ type: 'date', nullable: true })
  last_repair_on?: string | null;
}
