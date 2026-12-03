import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Precomputed year-in-review payload. Written only by the Python pipeline in
 * analytics/wrapped — the API never computes it on request.
 * Table: scripts/add-user-wrapped.sql
 */
@Entity('user_wrapped')
@Index('uq_user_wrapped_user_year', ['user_id', 'year'], { unique: true })
export class UserWrapped {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  user_id!: string;

  @Column({ type: 'smallint' })
  year!: number;

  @Column({ type: 'smallint', default: 1 })
  pipeline_version!: number;

  @Column({ type: 'jsonb' })
  payload!: Record<string, unknown>;

  @Column({ type: 'timestamptz' })
  generated_at!: Date;
}
