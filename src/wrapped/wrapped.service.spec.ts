import { NotFoundException } from '@nestjs/common';
import { QueryFailedError, Repository } from 'typeorm';
import { UserWrapped } from 'src/entities/user-wrapped.entity';
import { WrappedService } from './wrapped.service';

type Row = Pick<
  UserWrapped,
  'user_id' | 'year' | 'pipeline_version' | 'generated_at' | 'payload'
>;
type Where = { where: { user_id: string; year?: number } };

function makeService(rows: Row[]) {
  const repo = {
    find: ({ where }: Where) =>
      Promise.resolve(rows.filter((r) => r.user_id === where.user_id)),
    findOne: ({ where }: Where) =>
      Promise.resolve(
        rows.find(
          (r) => r.user_id === where.user_id && r.year === where.year,
        ) ?? null,
      ),
  };
  return new WrappedService(repo as unknown as Repository<UserWrapped>);
}

const row = (user_id: string, year: number, pipeline_version = 1): Row => ({
  user_id,
  year,
  pipeline_version,
  generated_at: new Date(),
  payload: { year, user: user_id },
});

describe('WrappedService', () => {
  const rows = [row('u1', 2026), row('u1', 2025, 99), row('u2', 2026)];

  it('returns the payload for the requesting user only', async () => {
    await expect(makeService(rows).get('u1', 2026)).resolves.toEqual({
      year: 2026,
      user: 'u1',
    });
  });

  it('404s when nothing was generated', async () => {
    await expect(makeService(rows).get('u1', 2024)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('hides payloads from an unsupported pipeline version', async () => {
    const svc = makeService(rows);
    await expect(svc.get('u1', 2025)).rejects.toBeInstanceOf(NotFoundException);
    const { years } = await svc.listYears('u1');
    expect(years.map((y) => y.year)).toEqual([2026]);
  });

  it('treats a missing table (migration not applied yet) as nothing generated', async () => {
    const missing = new QueryFailedError(
      'SELECT',
      [],
      Object.assign(new Error('relation "user_wrapped" does not exist'), {
        code: '42P01',
      }),
    );
    const repo = {
      find: () => Promise.reject(missing),
      findOne: () => Promise.reject(missing),
    };
    const svc = new WrappedService(repo as unknown as Repository<UserWrapped>);
    await expect(svc.listYears('u1')).resolves.toEqual({ years: [] });
    await expect(svc.get('u1', 2026)).rejects.toBeInstanceOf(NotFoundException);
  });
});
