import cds from '@sap/cds'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

// .env 파일을 process.env로 읽어 들인다 (Node.js 내장 기능, 추가 패키지 없음).
// 이미 설정된 환경변수가 있으면 그 값이 .env보다 우선한다.
const envFile = join(cds.root, '.env')
if (existsSync(envFile)) process.loadEnvFile(envFile)

// 나머지는 CAP 기본 서버를 그대로 쓴다.
export default cds.server
