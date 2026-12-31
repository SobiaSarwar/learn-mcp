// Who belongs to which company. These questions are asked of the sign-in
// database every time, so a change of role or a removal counts at once.

export interface Company {
	id: string;
	name: string;
	role: string;
}

export async function listCompanies(db: D1Database, userId: string): Promise<Array<Company>> {
	const { results } = await db
		.prepare(
			`SELECT o.id, o.name, m.role FROM member m
			JOIN organization o ON o.id = m.organizationId
			WHERE m.userId = ?1 ORDER BY o.name, o.id`,
		)
		.bind(userId)
		.all<Company>();
	return results;
}

// The person's role in one company today, or null when they don't belong to it.
export function findRole(db: D1Database, companyId: string, userId: string) {
	return db
		.prepare("SELECT role FROM member WHERE organizationId = ?1 AND userId = ?2")
		.bind(companyId, userId)
		.first<string>("role");
}

// Everyone gets a company of their own the first time they sign in, as its
// admin. The ID comes from the user's ID, so two sign-ins at the same moment
// can't make two companies, and a batch saves both rows or neither.
export async function createPersonalCompany(db: D1Database, userId: string): Promise<void> {
	const companyId = `personal-${userId}`;
	const now = new Date().toISOString();
	await db.batch([
		db
			.prepare(
				`INSERT INTO organization (id, name, slug, createdAt)
				SELECT ?1, name || '''s company', ?1, ?2 FROM "user" WHERE id = ?3
				ON CONFLICT DO NOTHING`,
			)
			.bind(companyId, now, userId),
		// Only an empty company takes its creator in. Without this check, a person
		// who had been removed would come back as admin by signing in again.
		db
			.prepare(
				`INSERT INTO member (id, organizationId, userId, role, createdAt)
				SELECT ?1, ?2, ?3, 'admin', ?4
				WHERE NOT EXISTS (SELECT 1 FROM member WHERE organizationId = ?2)`,
			)
			.bind(crypto.randomUUID(), companyId, userId, now),
	]);
}
