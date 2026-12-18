const serviceId = 'b9c9b000-c435-43f3-94fc-36e5df893d01';
const uuid = number => serviceId.replace('b000-', 'b00' + number + '-');
const byId = id => document.getElementById(id);
const show = text => { byId('status').textContent = text; };
const form = byId('wifi');
const sessionCode = new URLSearchParams(location.hash.slice(1)).get('code') || '';
if (location.hash) history.replaceState(null, '', location.pathname + location.search);
if (/^[\w-]{43}$/.test(sessionCode)) {
  byId('code').value = sessionCode;
  byId('code').closest('label').hidden = true;
  show('Code de session chargé depuis le QR.');
}
let command, status, submitted = false;

async function readStatus() {
  const view = await status.readValue();
  return new TextDecoder().decode(view).split(',');
}

byId('connect').onclick = async () => {
  if (!navigator.bluetooth) {
    show('Ouvre cette page en HTTPS dans Chrome sur Android.');
    return;
  }
  byId('connect').disabled = true;
  let step = 'Recherche de la station';
  try {
    const device = await navigator.bluetooth.requestDevice({
      filters: [{services: [serviceId]}, {namePrefix: 'Station Météo'}, {namePrefix: 'Station'}],
      optionalServices: [serviceId],
    });
    step = 'Connexion Bluetooth';
    device.addEventListener('gattserverdisconnected', () => {
      form.hidden = true;
      form.style.display = 'none';
      show(submitted ? 'Bluetooth interrompu après l’envoi. Vérifie le réseau du Pi pour connaître le résultat.'
        : 'Station déconnectée.');
    });
    const connection = await device.gatt.connect();
    step = 'Ouverture du service Bizanos';
    const service = await connection.getPrimaryService(serviceId);
    command = await service.getCharacteristic(uuid(1));
    status = await service.getCharacteristic(uuid(2));
    step = 'Lecture de l’état de la station';
    const [version, action, state] = await readStatus();
    if (version !== 'v1' || action !== 'wifi' || state !== 'ready') {
      show('Démarre une nouvelle session de configuration sur le Pi.');
      return;
    }
    form.hidden = false;
    form.style.display = 'grid';
    show('Station connectée.');
  } catch (error) {
    show(step + ' — ' + error.name + ' : ' + error.message);
  } finally {
    byId('connect').disabled = false;
  }
};

form.onsubmit = async event => {
  event.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const code = byId('code').value.trim();
    if (!/^[\w-]{43}$/.test(code)) throw new Error('code');
    const key = Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/') + '='), c => c.charCodeAt(0));
    const cryptoKey = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
    const encoder = new TextEncoder();
    const ssid = byId('ssid').value;
    if (encoder.encode(ssid).length > 32) throw new Error('ssid');
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const message = encoder.encode(JSON.stringify({action: 'wifi', ssid, password: byId('password').value}));
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({
      name: 'AES-GCM', iv: nonce, additionalData: encoder.encode('bizanos-wifi-v1'),
    }, cryptoKey, message));
    const packet = new Uint8Array(nonce.length + encrypted.length);
    packet.set(nonce);
    packet.set(encrypted, nonce.length);
    for (let i = 0; i < packet.length; i += 19) {
      const chunk = packet.slice(i, i + 19);
      await command.writeValueWithResponse(Uint8Array.of(i === 0 ? 0 : i + 19 >= packet.length ? 2 : 1, ...chunk));
    }
    submitted = true;
    byId('password').value = '';
    byId('code').value = '';
    show('Connexion Wi-Fi en cours…');
    for (let attempt = 0; attempt < 60; attempt++) {
      const [, , state] = await readStatus();
      if (state !== 'busy') {
        show({ok: 'Le Pi est connecté au nouveau réseau.', 'test-ok': 'Transmission vérifiée en mode essai.',
          failed: 'Le Pi n’a pas pu appliquer le nouveau réseau.'}[state] || 'Résultat indisponible.');
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    show('Le Pi n’a pas encore confirmé la connexion.');
  } catch (error) {
    show(submitted ? 'Demande envoyée. Le résultat n’a pas pu être lu via Bluetooth.' : error.message === 'code' ? 'Vérifie le code de session.' : error.message === 'ssid'
      ? 'Le nom du réseau dépasse 32 octets.' : 'Transmission refusée. Vérifie le code et la session Bluetooth.');
  } finally {
    button.disabled = false;
  }
};
