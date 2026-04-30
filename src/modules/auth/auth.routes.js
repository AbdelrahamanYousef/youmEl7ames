const { Router } = require('express');
const controller = require('./auth.controller');
const { authUser } = require('../../middleware/auth');
const validate = require('../../middleware/validate');
const { z } = require('zod');

const router = Router();

// Admin login
router.post('/admin/login', validate({
    body: z.object({
        email: z.string().email(),
        password: z.string().min(1),
    }),
}), controller.adminLogin);

// Donor OTP flow
router.post('/donor/login', validate({
    body: z.object({ phone: z.string().min(10).max(15) }),
}), controller.sendOtp);

router.post('/donor/verify-otp', validate({
    body: z.object({
        phone: z.string().min(10).max(15),
        otp: z.string().length(4),
    }),
}), controller.verifyOtp);

// Complete donor registration (requires auth)
router.post('/donor/register', authUser, validate({
    body: z.object({
        name: z.string().min(3),
        nameEn: z.string().optional(),
        email: z.string().email().optional(),
    }),
}), controller.register);

// Get current user
router.get('/me', controller.me);

// Refresh token
router.post('/refresh', validate({
    body: z.object({ refreshToken: z.string().min(1) }),
}), controller.refresh);

// Logout
router.post('/logout', controller.logout);

module.exports = router;
