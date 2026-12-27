import { fetch_user } from './users.ts';

export function greet_user(id: number): string {
	const user = fetch_user(id);

	return user ? `Hello, ${user.name}!` : 'Hello, stranger!';
}
