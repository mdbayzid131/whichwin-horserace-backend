import dotenv from "dotenv";
import path from "path";

dotenv.config({ path: path.join(process.cwd(), ".env") });

export default {
  node_env: process.env.NODE_ENV,
  port: process.env.PORT,
  ip_address: process.env.IP_ADDRESS,
  backend_url: process.env.BACKEND_URL,
  database_url: process.env.DATABASE_URL,
  bcrypt_salt_round: Number(process.env.BCRYPT_SALT_ROUND),
  cors_origin: process.env.CORS_ORIGIN,
  frontend_url: process.env.FRONTEND_URL,
  email: {
    from: process.env.EMAIL_FROM,
    user: process.env.EMAIL_USER,
    port: process.env.EMAIL_PORT,
    host: process.env.EMAIL_HOST,
    pass: process.env.EMAIL_PASS,
  },
  jwt: {
    jwt_secret: process.env.JWT_SECRET,
    jwt_expire_in: process.env.JWT_EXPIRE_IN,
    jwt_refresh_expire_in: process.env.JWT_REFRESH_EXPIRE_IN,
  },
  admin: {
    name: process.env.NAME,
    email: process.env.EMAIL,
    phone: process.env.PHONE,
    password: process.env.PASSWORD,
    avatar: process.env.AVATAR,
  },
  googlePlay: {
    clientEmail: process.env.GOOGLE_PLAY_CLIENT_EMAIL,
    privateKey: process.env.GOOGLE_PLAY_PRIVATE_KEY,
  },
  apple: {
    keyId: process.env.APPLE_KEY_ID,
    issuerId: process.env.APPLE_ISSUER_ID,
    privateKey: process.env.APPLE_PRIVATE_KEY,
    bundleId: process.env.APPLE_BUNDLE_ID,
    password: process.env.APPLE_SHARED_SECRET || process.env.APPLE_PASSWORD,
  },
  racing: {
    baseUrl: process.env.RACING_API_BASE_URL || "https://api.apihorseracing.com",
    apiKey: process.env.API_HORSE_RACING_KEY || process.env.RACING_API_KEY,
    apiSecret: process.env.RACING_API_SECRET,
  },
};
