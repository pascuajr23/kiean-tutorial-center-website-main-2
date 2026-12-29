import {mkdirSync,copyFileSync,cpSync,readdirSync,rmSync,existsSync,statSync,renameSync,linkSync} from 'node:fs';
import {join} from 'node:path';

// One folder per day (data/backups/YYYY-MM-DD) with the database, settings, branch photos and parents' uploads; the newest `keep` days stay.
// It is built in a temporary folder and swapped in when complete, so a failed run never costs the day's earlier backup.
export function runBackup({store,configFile,photosDir,uploadsDir,dir,keep=14,now=new Date()}){
  const day=phDay(now),target=join(dir,day),temporary=join(dir,`.${day}.tmp`);
  mkdirSync(dir,{recursive:true,mode:0o700});
  // Old days go first: on a full disk that makes the room this backup needs.
  for(const old of readdirSync(dir).filter(name=>/^\d{4}-\d{2}-\d{2}$/.test(name)&&name!==day).sort().slice(0,-(keep-1)))rmSync(join(dir,old),{recursive:true,force:true});
  for(const name of readdirSync(dir).filter(name=>/^\..*\.tmp$/.test(name)))rmSync(join(dir,name),{recursive:true,force:true});
  mkdirSync(temporary,{mode:0o700});
  const db=join(temporary,'bookings.sqlite');
  // VACUUM INTO writes a consistent copy even while bookings are being written.
  store.db.exec(`VACUUM INTO '${db.replaceAll("'","''")}'`);
  if(configFile&&existsSync(configFile))copyFileSync(configFile,join(temporary,'config.json'));
  if(photosDir&&existsSync(photosDir))cpSync(photosDir,join(temporary,'branch-photos'),{recursive:true});
  if(uploadsDir&&existsSync(uploadsDir))linkTree(uploadsDir,join(temporary,'uploads'));
  rmSync(target,{recursive:true,force:true});renameSync(temporary,target);
  return target;
}

// Uploads never change once saved, so 14 days of them share one copy on disk (hard links).
function linkTree(from,to){
  mkdirSync(to,{mode:0o700});
  for(const entry of readdirSync(from,{withFileTypes:true})){
    const source=join(from,entry.name),copy=join(to,entry.name);
    if(entry.isDirectory())linkTree(source,copy);
    else try{linkSync(source,copy);}catch{copyFileSync(source,copy);}
  }
}

// The Philippines is UTC+8 all year (no daylight saving), so folders are named by the Philippine date.
const PH_OFFSET=8*3_600_000,DAY=86_400_000;
export const phDay=date=>new Date(date.getTime()+PH_OFFSET).toISOString().slice(0,10);
export const msUntilPhMidnight=(now=new Date())=>DAY-((now.getTime()+PH_OFFSET)%DAY);

// Runs at every midnight Philippine time.
export function scheduleBackups(options){
  let timer;
  const next=()=>{timer=setTimeout(()=>{try{console.log('Backup saved:',runBackup(options));}catch(error){console.error('Backup failed:',error.message);}next();},msUntilPhMidnight()+1000);timer.unref();};
  next();
  return ()=>clearTimeout(timer);
}

// Newest first, for the admin Backups screen.
export function listBackups(dir){
  if(!existsSync(dir))return [];
  const size=path=>statSync(path).isDirectory()?readdirSync(path).reduce((sum,name)=>sum+size(join(path,name)),0):statSync(path).size;
  return readdirSync(dir).filter(name=>/^\d{4}-\d{2}-\d{2}$/.test(name)).sort().reverse().map(day=>{
    const folder=join(dir,day),photos=join(folder,'branch-photos');
    const db=join(folder,'bookings.sqlite');
    return {day,savedAt:statSync(existsSync(db)?db:folder).mtime.toISOString(),size:size(folder),database:existsSync(join(folder,'bookings.sqlite')),settings:existsSync(join(folder,'config.json')),photos:existsSync(photos)?readdirSync(photos).length:0};
  });
}
