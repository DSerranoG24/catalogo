import { prisma, readWithRetry } from "../config/prisma";

/**
 * T-4: every request starts by looking for its account, also the first one after a pause. It is one row by its key: if it takes this long the
 * connection is lost, and what the request does next already uses the new ones.
 */
const SESSION_DEADLINE_MS = 4000;

export async function findUserByEmail(email: string) {
  return readWithRetry("session.login", () => prisma.user.findUnique({
    where: {
      email,
    },
  }), SESSION_DEADLINE_MS);
}

export async function findUserById(id: string) {
  return readWithRetry("session.user", () => prisma.user.findUnique({
    where: {
      id,
    },
  }), SESSION_DEADLINE_MS);
}

export async function findUserRoleById(id: string) {
  return prisma.user.findUnique({ where: { id }, select: { role: true } });
}

export async function createUser(data: {
  email: string;
  passwordHash: string;
  name?: string;
}, database = prisma) {
  return database.user.create({
    data: { email: data.email, passwordHash: data.passwordHash, name: data.name, role: "USER" },
  });
}

export async function findUserByGoogleId(googleId: string) {
  return prisma.user.findUnique({ where: { googleId } });
}

export async function createGoogleUser(data: {
  email: string;
  name?: string;
  googleId: string;
  emailVerifiedAt?: Date;
}, database = prisma) {
  return database.user.create({ data: { email: data.email, name: data.name, googleId: data.googleId, emailVerifiedAt: data.emailVerifiedAt, role: "USER" } });
}

export async function linkGoogleUser(userId: string, email: string, passwordHash: string, sessionVersion: number, googleId: string, authoritative: boolean) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
    const current = await tx.user.findUnique({ where: { id: userId } });
    if (!current || current.email !== email || current.passwordHash !== passwordHash || current.sessionVersion !== sessionVersion || (current.googleId && current.googleId !== googleId)) throw new Error("GOOGLE_LINK_REJECTED");
    return tx.user.update({ where: { id: userId }, data: { googleId, ...(authoritative && !current.emailVerifiedAt ? { emailVerifiedAt: new Date() } : {}) } });
  });
}
