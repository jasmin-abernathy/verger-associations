// May run from a private, independent cron even when Passenger is idle.
import {DatabaseSync} from "node:sqlite";
import path from "node:path";
import {identityReviewConfig,purgeIdentityReviews} from "../identity-review.js";
const location=process.argv[2];
if(!location || !path.isAbsolute(location))throw Error("Absolute authority database path required");
process.umask(0o077);
const config=identityReviewConfig({...process.env,VERGER_AUTH_DB:location});
if(!config)throw Error("Identity review configuration unavailable");
const db=new DatabaseSync(location,{enableForeignKeyConstraints:true});
try {
  db.exec("PRAGMA busy_timeout=5000");
  purgeIdentityReviews(db,config);
} finally {db.close();}
