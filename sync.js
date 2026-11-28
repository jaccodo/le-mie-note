// Sincronizzazione tra dispositivi con Firebase (login Google + Firestore).
// Le note restano anche in locale: senza internet l'app funziona e le modifiche
// vengono inviate appena torna la connessione.
import { firebaseConfig } from './firebase-config.js';

const app = window.noteApp;
const V = '10.12.2';
const statusEl = document.getElementById('syncStatus');
const infoEl = document.getElementById('syncInfo');
const btn = document.getElementById('syncBtn');

function setStatus(icon, text) {
  statusEl.textContent = icon;
  statusEl.title = text;
  infoEl.textContent = text;
}

// Se l'app si apre senza internet riprovo da sola appena torna la linea.
function boot() {
  start().catch(err => {
    console.error(err);
    setStatus('⚠️', 'Sincronizzazione non disponibile (sei offline?)');
    window.addEventListener('online', boot, { once: true });
  });
}
if (firebaseConfig) boot();

async function start() {
  const [{ initializeApp }, auth, fs] = await Promise.all([
    import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`),
    import(`https://www.gstatic.com/firebasejs/${V}/firebase-auth.js`),
    import(`https://www.gstatic.com/firebasejs/${V}/firebase-firestore.js`),
  ]);
  const fb = initializeApp(firebaseConfig);
  const a = auth.getAuth(fb);
  const db = fs.initializeFirestore(fb, {
    localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }),
  });

  document.getElementById('syncBox').hidden = false;
  let unsubscribe = null;

  btn.onclick = async () => {
    if (a.currentUser) {
      if (!confirm('Uscire? Le note restano su questo dispositivo ma non verranno più sincronizzate.')) return;
      await auth.signOut(a);
      return;
    }
    const provider = new auth.GoogleAuthProvider();
    try {
      await auth.signInWithPopup(a, provider);
    } catch (e) {
      // Se il browser blocca il popup, uso il reindirizzamento della pagina.
      if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') {
        await auth.signInWithRedirect(a, provider);
      } else if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') {
        setStatus('⚠️', 'Accesso non riuscito: ' + e.message);
      }
    }
  };
  auth.getRedirectResult(a).catch(e => setStatus('⚠️', 'Accesso non riuscito: ' + e.message));

  auth.onAuthStateChanged(a, user => {
    if (unsubscribe) { unsubscribe(); unsubscribe = null; }
    app.sync.push = () => {};
    app.sync.remove = () => {};
    app.sync.pushCategories = () => {};
    if (!user) {
      btn.textContent = 'Accedi con Google';
      setStatus('', 'Non sincronizzato: accedi per avere le note su tutti i dispositivi');
      return;
    }
    btn.textContent = 'Esci';
    setStatus('⏳', `Sincronizzazione in corso… (${user.email})`);

    const col = fs.collection(db, 'users', user.uid, 'notes');
    const lastSyncKey = 'note-last-sync-' + user.uid;
    let first = true;

    app.sync.push = note => fs.setDoc(fs.doc(col, note.id), note);
    app.sync.remove = id => fs.deleteDoc(fs.doc(col, id));
    app.sync.pushCategories = doc => fs.setDoc(fs.doc(col, app.CAT_DOC), doc);

    unsubscribe = fs.onSnapshot(col, { includeMetadataChanges: true }, snap => {
      const remote = new Map(snap.docs.map(d => [d.id, d.data()]));

      // Le categorie viaggiano con le note, ma non sono una nota: vince la versione più recente.
      const remoteCats = remote.get(app.CAT_DOC);
      remote.delete(app.CAT_DOC);
      const localCats = app.getCategories();
      if (remoteCats && remoteCats.updated > localCats.updated) app.setCategories(remoteCats);
      else if (localCats.updated > (remoteCats ? remoteCats.updated : 0)) app.sync.pushCategories(localCats);

      if (first) {
        // Primo collegamento: unisce le note locali con quelle online.
        first = false;
        const lastSync = Number(localStorage.getItem(lastSyncKey) || 0);
        // Note eliminate qui quando la sincronizzazione non poteva partire: le tolgo anche online,
        // a meno che altrove siano state modificate dopo.
        const deleted = app.getDeleted();
        Object.entries(deleted).forEach(([id, at]) => {
          const r = remote.get(id);
          if (r && (r.updated || 0) <= at) {
            app.sync.remove(id);
            remote.delete(id);
          }
        });
        app.clearDeleted(Object.keys(deleted));
        app.getNotes().forEach(n => {
          const r = remote.get(n.id);
          // Nota nuova creata qui (o mai caricata): la invio. Se invece è più vecchia
          // dell'ultima sincronizzazione e online non c'è più, è stata eliminata altrove.
          if ((!r && n.updated > lastSync) || (r && n.updated > r.updated)) {
            app.sync.push(n);
            remote.set(n.id, n);
          }
        });
      }

      app.replaceAll([...remote.values()]);

      if (snap.metadata.fromCache) {
        setStatus('📴', `Offline: le modifiche verranno sincronizzate più tardi (${user.email})`);
      } else if (snap.metadata.hasPendingWrites) {
        setStatus('⏳', `Invio modifiche… (${user.email})`);
      } else {
        localStorage.setItem(lastSyncKey, String(Date.now()));
        setStatus('☁️', `Sincronizzato con ${user.email}`);
      }
    }, err => {
      console.error(err);
      setStatus('⚠️', 'Errore di sincronizzazione: ' + err.message);
    });
  });
}
