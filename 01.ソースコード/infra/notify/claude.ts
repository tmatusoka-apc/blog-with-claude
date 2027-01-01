import { GetParameterCommand, type SSMClient } from '@aws-sdk/client-ssm';
import type { Notice, Target } from './event.ts';

// 段階とHTTPステータスだけを持つ。元の例外には秘密情報が入る可能性があるため含めない
export class StageError extends Error {
  readonly stage: string;
  readonly status: number | null;
  constructor(stage: string, status: number | null = null) {
    super(stage);
    this.stage = stage;
    this.status = status;
  }
}

export interface Routine {
  url: string;
  token: string;
}

// トークンをほかの宛先に送らない
const URL_PATTERN = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/[\w-]+\/fire$/;
const TOKEN_PATTERN = /^[\x21-\x7e]+$/;

export async function loadRoutine(ssm: SSMClient, name: string): Promise<Routine> {
  let value: { url?: unknown; token?: unknown } | null;
  try {
    const { Parameter } = await ssm.send(new GetParameterCommand({ Name: name, WithDecryption: true }));
    value = JSON.parse(Parameter?.Value ?? '');
  } catch {
    throw new StageError('load-routine');
  }
  const { url, token } = value ?? {};
  if (typeof url !== 'string' || !URL_PATTERN.test(url)) throw new StageError('invalid-routine');
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) throw new StageError('invalid-routine');
  return { url, token };
}

export async function fire(routine: Routine, notice: Notice, target: Target, f: typeof fetch): Promise<void> {
  let status: number;
  try {
    const res = await f(routine.url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
      headers: {
        authorization: `Bearer ${routine.token}`,
        'anthropic-version': '2026-10-21',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ text: JSON.stringify({ ...notice, ...target }) }),
    });
    status = res.status;
    await res.body?.cancel(); // 本文にはセッションのURLが入るため読まない
  } catch {
    throw new StageError('fire');
  }
  if (status !== 200) throw new StageError('fire', status);
}
