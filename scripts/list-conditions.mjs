// Local only. Never expose saved searches through the public rankings API.
import { existsSync } from 'node:fs';
import { credentials, LsClient } from '../apps/api/dist/rankings/ls-client.js';

if (existsSync('apps/api/.env')) process.loadEnvFile('apps/api/.env');
const user = process.env.LS_USER_ID?.trim();
if (!user) {
  console.error('apps/api/.env에 LS_USER_ID(LS증권 로그인 ID)를 지정하세요.');
  process.exitCode = 1;
} else {
  try {
    const keys = credentials();
    if (!keys) throw Error('Missing LS credentials');
    const results = await new LsClient(keys).conditions(user);
    if (!results.length) console.log('조회된 서버 저장 조건식이 없습니다.');
    else {
      console.log('개인 설정입니다. 이 목록을 외부에 공유하지 마세요.');
      console.table(results.map(({ group, name, index }) => ({
        group, LS_CONDITION_NAME: name, LS_CONDITION_INDEX: index,
      })));
    }
  } catch (error) {
    const safe = /^(OAuth|t1866) (HTTP \d{3}|LS [A-Z0-9-]{1,12}|denied|rate limited)$/.test(error.message);
    console.error('조건 목록 조회 실패.', safe ? error.message : 'LS 키, 로그인 ID와 연결을 확인하세요.');
    process.exitCode = 1;
  }
}
