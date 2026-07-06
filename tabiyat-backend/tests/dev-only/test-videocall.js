const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream', // auto-grants camera/mic permission prompts
    ],
  });

  // --- Patient browser context ---
  const patientCtx = await browser.newContext({
    viewport: { width: 420, height: 800 },
    permissions: ['camera', 'microphone'],
  });
  const patient = await patientCtx.newPage();
  patient.on('pageerror', e => console.log('PATIENT PAGE ERROR:', e.message));

  // --- Doctor (admin) browser context ---
  const doctorCtx = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    permissions: ['camera', 'microphone'],
  });
  const doctor = await doctorCtx.newPage();
  doctor.on('pageerror', e => console.log('DOCTOR PAGE ERROR:', e.message));

  // Patient logs in and books a doctor consult
  await patient.goto('http://localhost:4000/', { waitUntil: 'networkidle' });
  await patient.click('.header-actions button:has-text("Login")');
  await patient.waitForTimeout(300);
  await patient.fill('#loginPhone', '9445566778');
  await patient.click('button:has-text("Send OTP")');
  await patient.waitForTimeout(500);
  const bodyText = await patient.textContent('body');
  const otp = bodyText.match(/Dev OTP:\s*(\d{6})/)[1];
  await patient.fill('#loginOtp', otp);
  await patient.fill('#loginName', 'Kavita Joshi');
  await patient.click('button:has-text("Verify")');
  await patient.waitForTimeout(600);

  await patient.click('button.nav-tab[data-page="doctors"]');
  await patient.waitForTimeout(400);
  await patient.click('#docGrid button:has-text("Book consult")');
  await patient.waitForTimeout(400);
  await patient.click('button:has-text("Confirm & pay")');
  await patient.waitForTimeout(800);
  console.log('Patient booked a consult');
  await patient.screenshot({ path: '/tmp/shot-call-1-patient-orders.png' });

  // Doctor logs into admin and sees the order
  await doctor.goto('http://localhost:4000/admin', { waitUntil: 'networkidle' });
  await doctor.fill('#username', 'admin');
  await doctor.fill('#password', 'ChangeMe123!');
  await doctor.click('button:has-text("Log in")');
  await doctor.waitForTimeout(600);
  await doctor.click('button.nav-btn[data-tab="orders"]');
  await doctor.waitForTimeout(500);
  await doctor.screenshot({ path: '/tmp/shot-call-2-admin-orders.png' });

  // Doctor joins the call first (waits as answerer)
  await doctor.click('button:has-text("Join call")');
  await doctor.waitForTimeout(800);
  await doctor.screenshot({ path: '/tmp/shot-call-3-doctor-waiting.png' });

  // Patient joins the call (becomes offerer)
  await patient.click('button:has-text("Join video call")');
  await patient.waitForTimeout(1500);
  await patient.screenshot({ path: '/tmp/shot-call-4-patient-connecting.png' });

  // Give WebRTC time to complete ICE/SDP handshake over the polling signaling channel
  await patient.waitForTimeout(4000);

  await patient.screenshot({ path: '/tmp/shot-call-5-patient-connected.png' });
  await doctor.screenshot({ path: '/tmp/shot-call-6-doctor-connected.png' });

  // Verify connection state via the actual RTCPeerConnection, not just UI text
  const patientState = await patient.evaluate(() => window.callState ? window.callState.pc.connectionState : 'no-call');
  const doctorState = await doctor.evaluate(() => window.callState ? window.callState.pc.connectionState : 'no-call');
  console.log('Patient pc.connectionState:', patientState);
  console.log('Doctor pc.connectionState:', doctorState);

  const patientStatusText = await patient.textContent('#callStatusText').catch(()=>null);
  const doctorStatusText = await doctor.textContent('#callStatusText').catch(()=>null);
  console.log('Patient status banner:', patientStatusText);
  console.log('Doctor status banner:', doctorStatusText);

  // Test mic/cam toggle
  await patient.click('#callMicBtn');
  await patient.waitForTimeout(300);
  const micMuted = await patient.evaluate(() => window.callState ? !window.callState.micOn : null);
  console.log('Mic muted after toggle:', micMuted);
  await patient.screenshot({ path: '/tmp/shot-call-7-mic-muted.png' });

  // Patient ends the call — doctor side should detect hangup
  await patient.click('.call-btn.end');
  await patient.waitForTimeout(2000);
  await doctor.screenshot({ path: '/tmp/shot-call-8-doctor-after-hangup.png' });
  const doctorCallEnded = await doctor.evaluate(() => window.callState === null);
  console.log('Doctor detected hangup (callState cleared):', doctorCallEnded);

  await browser.close();

  if(patientState === 'connected' && doctorState === 'connected'){
    console.log('VIDEO CALL TEST: CONNECTION ESTABLISHED SUCCESSFULLY');
  } else {
    console.log('VIDEO CALL TEST: CONNECTION DID NOT REACH "connected" STATE - see states above');
    process.exitCode = 1;
  }
})().catch(e => { console.error('FATAL:', e.message); process.exit(1); });
