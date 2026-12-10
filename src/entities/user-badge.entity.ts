import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

/** A stored badge (bug_hunter, max). Computed badges never get a row. */
@Entity('user_badges')
export class UserBadge {
  @PrimaryColumn('uuid')
  user_id!: string;

  @PrimaryColumn({ type: 'varchar', length: 32 })
  badge!: string;

  @Column({ type: 'int', default: 1 })
  count!: number;

  /** For max: Monday of the last week this user finished #1. */
  @Column({ type: 'date', nullable: true })
  last_awarded_for?: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  note?: string | null;

  @Column({ type: 'uuid', nullable: true })
  awarded_by?: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at!: Date;
}
