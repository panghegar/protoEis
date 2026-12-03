export function requireTestDatabase(allowCleanup=false){
 const target=new URL(process.env.DATABASE_URL!);
 const port=process.env.EIS_TEST_DATABASE_PORT||'55439';
 if(!/^\d{1,5}$/.test(port)||!['127.0.0.1','localhost'].includes(target.hostname)||target.port!==port||
  !(target.pathname==='/eis_ci'||allowCleanup&&target.pathname.startsWith('/eis_cleanup_test_')))
  throw Error('Tests require an isolated local eis_ci database on the explicitly configured test port.');
}
