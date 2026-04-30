const bcrypt = require('bcryptjs');
const prisma = require('../../lib/prisma');
const { generateToken, generateRefreshToken, verifyRefreshToken } = require('../../lib/jwt');
const config = require('../../config');
const ApiError = require('../../shared/ApiError');

/**
 * Admin login with email + password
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
            nameEn: "", 
            role: user.role,
            roleEn: "Admin",
            loggedInAt: new Date().toISOString()
        },
    };
}

/**
 * Send OTP to user phone (demo mode — always succeeds)
 */
async function sendOtp(phone) {
    const user = await prisma.user.findFirst({ where: { phone } });
    return { message: 'OTP sent', isNewUser: !user };
}

/**
 * Verify OTP and return token
 */
async function verifyOtp(phone, otp) {
    if (otp !== config.demoOtp) {
        throw ApiError.badRequest('Invalid OTP');
    }

    let user = await prisma.user.findFirst({ where: { phone } });
    const isNewUser = !user;

    if (!user) {
        // Create a new USER-role account for the phone number
        user = await prisma.user.create({
            data: {
                phone,
                name: phone, // placeholder until registration
                email: `${phone}@placeholder.local`,
                passwordHash: '', // OTP-only user, no password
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
            nameEn: "", 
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
 * Complete user registration (name, email)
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
            nameEn: data.nameEn || "", 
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
    const user = await prisma.user.findUnique({
        where: { id: userId }
    });
    if (!user) return { user: null };

    if (user.role === 'ADMIN') {
        return {
            user: { 
                email: user.email, 
                name: user.name, 
                nameEn: "", 
                role: user.role,
                roleEn: "Admin",
                loggedInAt: new Date().toISOString()
            }
        };
    } else {
        const stats = await prisma.donation.aggregate({
            where: { userId: user.id, status: 'SUCCESS' },
            _sum: { amount: true },
            _count: { id: true }
        });

        return {
            user: { 
                phone: user.phone, 
                name: user.name, 
                nameEn: "", 
                email: user.email.includes('@placeholder.local') ? null : user.email, 
                joinDate: user.createdAt.toISOString().split('T')[0],
                totalDonations: stats._sum.amount ? Number(stats._sum.amount) : 0,
                donationCount: stats._count.id,
                isNew: false,
                loggedInAt: new Date().toISOString()
            }
        };
    }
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

module.exports = { adminLogin, sendOtp, verifyOtp, registerUser, getCurrentUser, refreshTokens };
