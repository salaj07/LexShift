const nodemailer = require('nodemailer');
const logger = require('../utils/logger');

const transporter = nodemailer.createTransport({
  host: 'smtp.gmail.com',
  port: 587,
  secure: false, // true for 465
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
});

async function sendOTP(email, otp) {
  try {
    await transporter.sendMail({
      from: `"Auth App" <${process.env.EMAIL_USER}>`,
      to: email,    
      subject: 'Your OTP Code',
      text: `Your OTP is ${otp}. It will expire in 5 minutes.`,
    });

    logger.info(`OTP email sent to ${email}`);
    console.log('Email sent successfully');
  } catch (error) {
    console.error(`Failed to send OTP email to ${email}:`, error);
    logger.error(`Email send failed for ${email}: ${error.message}`);
  }
}

module.exports = { sendOTP };