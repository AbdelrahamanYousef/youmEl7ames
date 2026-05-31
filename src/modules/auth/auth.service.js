const bcrypt = require('bcryptjs');
const prisma = require('../../lib/prisma');
const { generateToken, generateRefreshToken, verifyRefreshToken } = require('../../lib/jwt');
const config = require('../../config');
const ApiError = require('../../shared/ApiError');
const { generateOtp, sendVerificationEmail } = require('../../lib/email');

/**
 * Register a new user with email + password
 * Creates the account, sends OTP to email, returns token + user (unverified)
 */
async function register(email, password, name) {
    // Check if email already exists
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
        throw ApiError.conflict('Email already registered');
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const otp = generateOtp();
    const otpExpiry = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

    const user = await prisma.user.create({
        data: {
            email,
            name,
            passwordHash,
            role: 'USER',
            emailVerified: false,
            verificationOtp: otp,
            verificationOtpExpiry: otpExpiry,
        },
    });

    // Send OTP email
    await sendVerificationEmail(email, otp);

    const payload = { id: user.id, role: user.role };
    const token = generateToken(payload);

    return {
        token,
        user: {
            id: user.id,
            email: user.email,
            name: user.name,
            emailVerified: false,
            loggedInAt: new Date().toISOString(),
        },
        message: 'Verification OTP sent to your email',
    };
}

/**
 * Verify email with OTP code
 */
async function verifyEmail(userId, otp) {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
        throw ApiError.notFound('User not found');
    }

    if (user.emailVerified) {
        return {
            user: buildUserResponse(user),
            message: 'Email already verified',
        };
    }

    if (!user.verificationOtp || !user.verificationOtpExpiry) {
        throw ApiError.badRequest('No verification pending. Please request a new code.');
    }

    if (new Date() > user.verificationOtpExpiry) {
        throw ApiError.badRequest('Verification code expired. Please request a new code.');
    }

    if (user.verificationOtp !== otp) {
        throw ApiError.badRequest('Invalid verification code');
    }

    const updated = await prisma.user.update({
        where: { id: userId },
        data: {
            emailVerified: true,
            verificationOtp: null,
            verificationOtpExpiry: null,
        },
    });

    return {
        user: buildUserResponse(updated),
        message: 'Email verified successfully',
    };
}

/**
 * Resend verification OTP
 */
async function resendVerification(userId) {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
        throw ApiError.notFound('User not found');
    }

    if (user.emailVerified) {
        throw ApiError.badRequest('Email already verified');
    }

    const otp = generateOtp();
    const otpExpiry = new Date(Date.now() + 15 * 60 * 1000);

    await prisma.user.update({
        where: { id: userId },
        data: {
            verificationOtp: otp,
            verificationOtpExpiry: otpExpiry,
        },
    });

    await sendVerificationEmail(user.email, otp);

    return { message: 'New verification code sent' };
}

/**
 * Login with email + password (for both donors and admins)
 */
async function login(email, password) {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || user.deletedAt) {
        throw ApiError.unauthorized('Invalid email or password');
    }

    if (user.status !== 'ACTIVE') {
        throw ApiError.unauthorized('Account is inactive');
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
        throw ApiError.unauthorized('Invalid email or password');
    }

    // Block login if email is not verified
    if (!user.emailVerified) {
        throw ApiError.forbidden('Please verify your email before logging in. Check your inbox for the verification code.');
    }

    const payload = { id: user.id, role: user.role };
    const token = generateToken(payload);

    return {
        token,
        user: buildUserResponse(user),
    };
}

/**
 * Admin login with email + password (role-restricted)
 */
async function adminLogin(email, password) {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || user.deletedAt) {
        throw ApiError.unauthorized('Invalid email or password');
    }
    if (user.role !== 'ADMIN') {
        throw ApiError.unauthorized('Admin access required');
    }
    if (user.status !== 'ACTIVE') {
        throw ApiError.unauthorized('Account is inactive');
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
        throw ApiError.unauthorized('Invalid email or password');
    }

    const payload = { id: user.id, role: user.role };
    const token = generateToken(payload);

    return {
        token,
        user: {
            email: user.email,
            name: user.name,
            nameEn: '',
            role: user.role,
            roleEn: 'Admin',
            loggedInAt: new Date().toISOString(),
        },
    };
}

/**
 * Send OTP to user phone (legacy — kept for backward compat)
 */
async function sendOtp(phone) {
    const user = await prisma.user.findFirst({ where: { phone } });
    return { message: 'OTP sent', isNewUser: !user };
}

/**
 * Verify phone OTP and return token (legacy — kept for backward compat)
 */
async function verifyOtp(phone, otp) {
    if (otp !== config.demoOtp) {
        throw ApiError.badRequest('Invalid OTP');
    }

    let user = await prisma.user.findFirst({ where: { phone } });
    const isNewUser = !user;

    if (!user) {
        user = await prisma.user.create({
            data: {
                phone,
                name: phone,
                email: `${phone}@placeholder.local`,
                passwordHash: '',
                role: 'USER',
            },
        });
    }

    const payload = { id: user.id, role: user.role };
    const token = generateToken(payload);

    const stats = await prisma.donation.aggregate({
        where: { userId: user.id, status: 'SUCCESS' },
        _sum: { amount: true },
        _count: { id: true }
    });

    return {
        token,
        user: {
            phone: user.phone,
            name: user.name,
            nameEn: '',
            email: user.email.includes('@placeholder.local') ? null : user.email,
            joinDate: user.createdAt.toISOString().split('T')[0],
            totalDonations: stats._sum.amount ? Number(stats._sum.amount) : 0,
            donationCount: stats._count.id,
            isNew: isNewUser,
            loggedInAt: new Date().toISOString()
        }
    };
}

/**
 * Complete user registration (legacy — kept for backward compat)
 */
async function registerUser(userId, data) {
    const user = await prisma.user.update({
        where: { id: userId },
        data: {
            name: data.name,
            email: data.email || undefined,
        },
    });

    const stats = await prisma.donation.aggregate({
        where: { userId: user.id, status: 'SUCCESS' },
        _sum: { amount: true },
        _count: { id: true }
    });

    return {
        user: {
            phone: user.phone,
            name: user.name,
            nameEn: data.nameEn || '',
            email: user.email.includes('@placeholder.local') ? null : user.email,
            joinDate: user.createdAt.toISOString().split('T')[0],
            totalDonations: stats._sum.amount ? Number(stats._sum.amount) : 0,
            donationCount: stats._count.id,
            isNew: false,
            loggedInAt: new Date().toISOString()
        }
    };
}

/**
 * Get current user from token
 */
async function getCurrentUser(userId) {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) return { user: null };

    return { user: buildUserResponse(user) };
}

/**
 * Refresh token
 */
async function refreshTokens(refreshToken) {
    const decoded = verifyRefreshToken(refreshToken);
    const payload = { id: decoded.id, role: decoded.role };
    return {
        token: generateToken(payload),
        refreshToken: generateRefreshToken(payload),
    };
}

/**
 * Build a consistent user response object
 */
function buildUserResponse(user) {
    const isPlaceholder = user.email?.includes('@placeholder.local');

    if (user.role === 'ADMIN') {
        return {
            email: user.email,
            name: user.name,
            nameEn: '',
            role: user.role,
            roleEn: 'Admin',
            emailVerified: user.emailVerified,
            loggedInAt: new Date().toISOString(),
        };
    }

    return {
        id: user.id,
        phone: user.phone,
        name: user.name,
        nameEn: '',
        email: isPlaceholder ? null : user.email,
        emailVerified: user.emailVerified,
        joinDate: user.createdAt.toISOString().split('T')[0],
        totalDonations: 0,
        donationCount: 0,
        loggedInAt: new Date().toISOString(),
    };
}

module.exports = {
    register, verifyEmail, resendVerification, login,
    adminLogin, sendOtp, verifyOtp, registerUser,
    getCurrentUser, refreshTokens,
};
