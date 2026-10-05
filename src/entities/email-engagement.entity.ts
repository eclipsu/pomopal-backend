import {
  Column,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from './user.entity';
import type { EngagementState } from '../engagement/engagement-policy';

/** Per-user email fatigue tracking. See engagement/engagement-policy.ts. */
@Entity('email_engagement')
export class EmailEngagement {
  @PrimaryColumn('uuid')
  user_id!: string;

  @OneToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @Column({ type: 'varchar', length: 16, default: 'active' })
  state!: EngagementState;

  @Column({ type: 'int', default: 0 })
  unanswered_count!: number;

  @Column({ type: 'timestamptz', nullable: true })
  pending_email_at!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  suppressed_at!: Date | null;

  @Column({ type: 'int', default: 0 })
  winback_step!: number;

  /** ISO timestamps of tracked emails in the last 7 days. */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  recent_email_at!: string[];

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at!: Date;
}
