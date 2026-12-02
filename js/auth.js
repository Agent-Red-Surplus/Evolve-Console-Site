/* Evolve Console account authentication and one-key cloud save linking. */
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const status = $("auth-status"), gameStatus = $("game-settings-status");
  const say = message => { if(status) status.textContent=message; };
  const sayGame = message => { if(gameStatus) gameStatus.textContent=message; };
  const config = window.EVOLVE_FIREBASE_CONFIG;
  const required=["auth-signin","auth-signup","auth-reset","auth-google"];
  if(!window.firebase || !config || !config.apiKey || config.apiKey.includes("PASTE_") || !config.appId || config.appId.includes("PASTE_")){
    say("Firebase Web app config is missing. Add the Web API key and App ID in the console repository Actions secrets.");
    required.forEach(id=>$(id).disabled=true); return;
  }
  try { if(!firebase.apps.length) firebase.initializeApp(config); }
  catch(e){ say("Firebase initialization failed: "+e.message); return; }
  const auth=firebase.auth(), db=firebase.firestore(), google=new firebase.auth.GoogleAuthProvider();
  google.setCustomParameters({prompt:"select_account"});
  const authForm=$("auth-form"), signed=$("auth-signed-in"), settings=$("game-settings");
  const username=$("auth-username"), email=$("auth-email"), password=$("auth-password");
  let activeGameKey="", loadingAccount=false, snapshotUnsubscribe=null;
  const profileRef=()=>db.collection("users").doc(auth.currentUser.uid);
  const linkRef=key=>db.collection("gameLinks").doc(key);
  const validKey=value=>/^EVK-[A-F0-9]{64}$/.test(value||"");
  function makeKey(){
    const bytes=new Uint8Array(32); crypto.getRandomValues(bytes);
    return "EVK-"+Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("").toUpperCase();
  }
  async function run(action){ try{await action();}catch(e){say(e.message||"Request failed.");sayGame(e.message||"Request failed.");} }
  async function ensureOneGameKey(){
    const userRef=profileRef();
    return db.runTransaction(async tx=>{
      const userDoc=await tx.get(userRef), data=userDoc.exists?userDoc.data():{};
      if(validKey(data.gameKey)){
        const gameRef=linkRef(data.gameKey), gameDoc=await tx.get(gameRef);
        if(!gameDoc.exists) tx.set(gameRef,{ownerUid:auth.currentUser.uid,gameKey:data.gameKey,state:"",sentAt:0,updatedAt:firebase.firestore.FieldValue.serverTimestamp()});
        return data.gameKey;
      }
      const key=makeKey(), gameRef=linkRef(key);
      tx.set(userRef,{gameId:firebase.firestore.FieldValue.delete(),cloudSync:firebase.firestore.FieldValue.delete(),gameKey:key,updatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});
      tx.set(gameRef,{ownerUid:auth.currentUser.uid,gameKey:key,state:"",sentAt:0,updatedAt:firebase.firestore.FieldValue.serverTimestamp()});
      return key;
    });
  }
  async function loadLatestSnapshot(showStatus=true){
    if(!auth.currentUser||!activeGameKey) return false;
    try{
      const doc=await linkRef(activeGameKey).get();
      if(!doc.exists){if(showStatus)sayGame("Your game key is linked, but the game has not uploaded a snapshot yet.");return false;}
      const data=doc.data();
      if(data.ownerUid!==auth.currentUser.uid||data.gameKey!==activeGameKey){if(showStatus)sayGame("Cloud key ownership check failed.");return false;}
      if(typeof data.state!=="string"||!data.state){if(showStatus)sayGame("Waiting for the game on your computer to send its first cloud snapshot.");return false;}
      if(!window.LZString) throw new Error("Save decoder did not load.");
      const decoded=LZString.decompressFromBase64(data.state);
      if(!decoded) throw new Error("The cloud save could not be decompressed.");
      const state=JSON.parse(decoded);
      const savedAt=data.updatedAt&&data.updatedAt.toDate?data.updatedAt.toDate():new Date(data.sentAt||Date.now());
      const imported=typeof window.importCloudSnapshot==="function"&&window.importCloudSnapshot(state,savedAt,activeGameKey);
      if(showStatus)sayGame(imported?"Latest cloud save loaded automatically.":"Live game data is already newer; showing the live state.");
      return !!imported;
    }catch(e){if(showStatus)sayGame("Could not load cloud save: "+(e.message||"Firestore error"));return false;}
  }
  function startSnapshotListener(){
    if(snapshotUnsubscribe){snapshotUnsubscribe();snapshotUnsubscribe=null;}
    if(!activeGameKey||!auth.currentUser)return;
    snapshotUnsubscribe=linkRef(activeGameKey).onSnapshot(doc=>{
      if(!doc.exists)return;
      const data=doc.data();
      if(data.ownerUid!==auth.currentUser.uid||data.gameKey!==activeGameKey||typeof data.state!=="string"||!data.state)return;
      try{
        if(!window.LZString)return;
        const decoded=LZString.decompressFromBase64(data.state);
        if(!decoded)return;
        const state=JSON.parse(decoded);
        const savedAt=data.updatedAt&&data.updatedAt.toDate?data.updatedAt.toDate():new Date(data.sentAt||Date.now());
        const imported=typeof window.importCloudSnapshot==="function"&&window.importCloudSnapshot(state,savedAt,activeGameKey);
        if(imported)sayGame("Latest cloud snapshot updated automatically.");
      }catch(e){sayGame("Cloud snapshot update could not be decoded: "+(e.message||e));}
    },error=>sayGame("Cloud snapshot listener failed: "+(error.message||error)));
  }
  async function loadAccount(user){
    loadingAccount=true; settings.hidden=false;
    try{
      activeGameKey=await ensureOneGameKey();
      $("game-key-value").textContent=activeGameKey;
      $("game-key-copy").disabled=false;
      $("game-key-recover").disabled=false;
      sayGame("One permanent cloud key is saved to your account. Attach it in the game on your computer.");
      await loadLatestSnapshot(true);
      startSnapshotListener();
    }catch(e){
      activeGameKey="";
      $("game-key-value").textContent="Could not load key";
      $("game-key-copy").disabled=true;
      $("game-key-recover").disabled=false;
      sayGame("Could not create/load your account's cloud key. Firestore rules may need deployment: "+(e.message||"Firestore error"));
    }finally{loadingAccount=false;}
  }
  $("game-key-recover").addEventListener("click",()=>run(async()=>{
    if(!auth.currentUser)throw new Error("Sign in to recover your account cloud key.");
    activeGameKey=await ensureOneGameKey();
    $("game-key-value").textContent=activeGameKey;
    $("game-key-copy").disabled=false;
    $("game-key-recover").disabled=false;
    sayGame("Recovered the same permanent cloud key from your account. No new key was generated.");
    await loadLatestSnapshot(false);
  }));
  $("game-key-copy").addEventListener("click",()=>run(async()=>{
    if(!validKey(activeGameKey))throw new Error("Your account cloud key is not ready.");
    await navigator.clipboard.writeText(activeGameKey);
    sayGame("Cloud key copied. In your game, click [Attach Cloud Key] and paste it.");
  }));
  $("auth-signup").addEventListener("click",()=>run(async()=>{
    const name=username.value.trim();
    if(name.length<2||name.length>32)throw new Error("Choose a username between 2 and 32 characters.");
    const credential=await auth.createUserWithEmailAndPassword(email.value.trim(),password.value);
    await credential.user.updateProfile({displayName:name});
    await credential.user.sendEmailVerification();
    say("Account created. Check your email to verify your address.");
  }));
  $("auth-signin").addEventListener("click",()=>run(async()=>{
    await auth.signInWithEmailAndPassword(email.value.trim(),password.value);say("Signed in successfully.");
  }));
  $("auth-reset").addEventListener("click",()=>run(async()=>{
    const value=email.value.trim();if(!value)throw new Error("Enter your account email first.");
    await auth.sendPasswordResetEmail(value);say("Password reset email sent. Check your inbox and spam folder.");
  }));
  $("auth-google").addEventListener("click",()=>run(async()=>{await auth.signInWithPopup(google);say("Signed in with Google.");}));
  $("auth-signout").addEventListener("click",()=>run(()=>auth.signOut()));
  auth.onAuthStateChanged(user=>{
    authForm.hidden=!!user;signed.hidden=!user;settings.hidden=!user;
    if(user){
      $("auth-user-label").textContent="Signed in as "+(user.displayName||user.email||"Google account");
      $("auth-description").textContent="Your account stores one permanent cloud key and automatically loads the latest game snapshot.";
      say(user.emailVerified?"Signed in · email verified.":"Signed in · email verification pending.");
      loadAccount(user);
    }else{
      if(snapshotUnsubscribe){snapshotUnsubscribe();snapshotUnsubscribe=null;}
      activeGameKey="";
      $("game-key-value").textContent="Sign in to create your one cloud key";
      $("game-key-copy").disabled=true;
      $("game-key-recover").disabled=true;
      say("Signed out.");sayGame("Sign in to view your account cloud key.");
    }
  });
})();
