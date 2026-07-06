// SMS sending stub.
//
// TODO: replace the body of sendOtpSms() with a real call to an SMS gateway,
// e.g. MSG91, Twilio, or Gupshup \u2014 all of which expose a simple HTTPS REST API
// you can call with Node's built-in `https` module (see src/utils/razorpay.js
// for an example of calling a JSON REST API without any SDK/package).
//
// Until then, in DEV_MODE the OTP is simply logged to the console and also
// returned in the API response so you can log in during development without
// a real phone.

async function sendOtpSms(phone, otp) {
  const devMode = process.env.DEV_MODE !== 'false';
  if (devMode) {
    console.log(`[DEV SMS] OTP for ${phone}: ${otp}`);
    return { sent: true, dev: true };
  }
  // --- Real provider example (MSG91-style) ---
  // const https = require('https');
  // const body = JSON.stringify({ mobile: phone, otp });
  // ... make the HTTPS POST request to your provider here ...
  throw new Error('No SMS provider configured. Set DEV_MODE=true for development, or implement sendOtpSms().');
}

module.exports = { sendOtpSms };
