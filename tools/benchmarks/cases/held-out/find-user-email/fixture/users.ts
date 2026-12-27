export type User = { id: number; name: string; email: string };

const users: User[] = [
	{ id: 1, name: 'Ada', email: 'ada@analytical.example' },
	{ id: 2, name: 'Grace', email: 'grace@navy.example' },
];

export function find_user(id: number): User | undefined {
	return users.find((user) => user.id === id);
}

export function user_label(id: number): string {
	const user = find_user(id);

	return user ? `${user.name} <${user.email}>` : 'unknown user';
}
