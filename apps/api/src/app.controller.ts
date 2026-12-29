import { Controller, Get } from '@nestjs/common';

@Controller()
export class AppController {
  @Get('health')
  health() {
    return { status: 'ok' };
  }

  @Get('rankings')
  rankings() {
    return {
      source: 'demo',
      items: [
        { name: '한빛로보틱스', market: 'KOSDAQ', price: 28400, changeRate: 29.82 },
        { name: '오름에너지', market: 'KOSPI', price: 51200, changeRate: 24.12 },
        { name: '새벽반도체', market: 'KOSDAQ', price: 17350, changeRate: 18.43 },
        { name: '푸른모빌리티', market: 'KOSPI', price: 38900, changeRate: 15.09 },
        { name: '나래광학', market: 'KOSDAQ', price: 9460, changeRate: 12.35 },
      ],
    };
  }
}
