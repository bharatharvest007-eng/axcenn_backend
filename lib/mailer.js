/* =========================================================
   AXCENN CONSULTING — enquiry email notifications
   Sends each new employer enquiry to NOTIFY_EMAIL (default
   admin@axcennconsulting.com) through any SMTP account.
   Configure with SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS
   and SMTP_FROM. Without SMTP_HOST, email is skipped and the
   enquiry is still stored in the database.
   ========================================================= */
'use strict';

const nodemailer = require('nodemailer');

const NOTIFY_EMAIL = process.env.NOTIFY_EMAIL || 'admin@axcennconsulting.com';
let transport = null;

function mailConfigured() {
  return !!process.env.SMTP_HOST;
}

function getTransport() {
  if (!transport) {
    const port = Number(process.env.SMTP_PORT) || 587;
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 10000
    });
  }
  return transport;
}

// Plain text only: no submitted value is ever interpreted as HTML.
function enquiryText(lead, id) {
  const rows = [
    ['Full name', lead.fullName],
    ['Company', lead.company],
    ['Business email', lead.email],
    ['Contact number', lead.phone || '(not provided)'],
    ['Job title', lead.jobTitle],
    ['Industry', lead.industry],
    ['Hiring location', lead.location],
    ['Vacancies', String(lead.vacancies)],
    ['Hiring timeline', lead.timeline],
    ['Submitted from', lead.page || '(unknown page)'],
    ['Enquiry number', id == null ? '(n/a)' : '#' + id]
  ];
  return 'New employer hiring enquiry from the AXCENN website.\n\n' +
    rows.map(([k, v]) => `${k}: ${v}`).join('\n') +
    '\n\nAdditional requirements:\n' + (lead.requirements || '(none)') +
    '\n\nThe enquirer consented to AXCENN storing and using these details to respond.\n' +
    'Reply to this email to respond directly. Manage enquiries in the AXCENN admin panel.\n';
}

// Strip CR/LF so submitted values cannot inject extra mail headers.
const oneLine = s => String(s).replace(/[\r\n]+/g, ' ').slice(0, 150);

async function sendEnquiryEmail(lead, id) {
  if (!mailConfigured()) return { sent: false, reason: 'not-configured' };
  await getTransport().sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: NOTIFY_EMAIL,
    replyTo: { name: oneLine(lead.fullName), address: lead.email },
    subject: oneLine(`New hiring enquiry #${id}: ${lead.jobTitle} (${lead.vacancies}) - ${lead.company}`),
    text: enquiryText(lead, id)
  });
  return { sent: true };
}

module.exports = { sendEnquiryEmail, mailConfigured, NOTIFY_EMAIL };
