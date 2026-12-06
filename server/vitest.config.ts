import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // 모든 테스트 파일이 같은 Postgres 테스트 DB를 쓰므로 파일 단위 병렬 실행을 끈다.
    fileParallelism: false,
  },
})
