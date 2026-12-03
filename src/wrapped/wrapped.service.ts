import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { UserWrapped } from 'src/entities/user-wrapped.entity';

/** Payload shapes this API knows how to serve. Older rows are hidden until regenerated. */
export const SUPPORTED_WRAPPED_VERSIONS = [1];

/** Postgres "undefined_table": the user_wrapped migration hasn't been applied yet. */
function isMissingTable(err: unknown): boolean {
  return (
    err instanceof QueryFailedError &&
    (err.driverError as { code?: string } | undefined)?.code === '42P01'
  );
}

@Injectable()
export class WrappedService {
  constructor(
    @InjectRepository(UserWrapped)
    private readonly repo: Repository<UserWrapped>,
  ) {}

  async listYears(userId: string) {
    let rows: UserWrapped[];
    try {
      rows = await this.repo.find({
        where: { user_id: userId },
        select: ['year', 'generated_at', 'pipeline_version'],
        order: { year: 'DESC' },
      });
    } catch (err) {
      // Deployed before the table exists: behave as "nothing generated yet", not a 500.
      if (isMissingTable(err)) return { years: [] };
      throw err;
    }
    return {
      years: rows
        .filter((r) => SUPPORTED_WRAPPED_VERSIONS.includes(r.pipeline_version))
        .map((r) => ({ year: r.year, generated_at: r.generated_at })),
    };
  }

  async get(userId: string, year: number) {
    let row: UserWrapped | null;
    try {
      row = await this.repo.findOne({ where: { user_id: userId, year } });
    } catch (err) {
      if (isMissingTable(err))
        throw new NotFoundException(`No Wrapped for ${year} yet`);
      throw err;
    }
    if (!row || !SUPPORTED_WRAPPED_VERSIONS.includes(row.pipeline_version)) {
      throw new NotFoundException(`No Wrapped for ${year} yet`);
    }
    return row.payload;
  }
}
