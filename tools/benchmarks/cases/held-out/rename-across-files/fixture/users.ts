export type User = { id: number; name: string };

const users: User[] = [
	{ id: 1, name: 'Ada' },
	{ id: 2, name: 'Grace' },
];

export function fetch_user(id: number): User | null {
	return users.find((user) => user.id === id) ?? null;
}
