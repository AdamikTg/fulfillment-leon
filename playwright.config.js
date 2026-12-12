import { defineConfig } from '@playwright/test';
const browserName=process.env.REESTR_BROWSER || 'chromium';
const port=process.env.REESTR_TEST_PORT || '4173';
const baseURL='http://127.0.0.1:'+port;
export default defineConfig({
  testDir:'tests',workers:1,timeout:45000,reporter:'line',
  use:{browserName,locale:'ru-RU',baseURL,launchOptions:browserName==='chromium'?{executablePath:process.env.CHROMIUM || '/usr/bin/chromium'}:{}},
  webServer:{
    command:'node scripts/build.mjs && node scripts/local.mjs',
    url:baseURL+'/',
    env:{PORT:port,REESTR_LOCAL_DIR:'.local/test-'+Date.now(),REESTR_TEST_PASSWORD:'test-setup-password',RESET_EMAIL:'account@example.test'},
    timeout:20000,
  },
});
