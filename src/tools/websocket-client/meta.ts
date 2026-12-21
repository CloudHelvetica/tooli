import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'WebSocket & MQTT Client',
	description:
		'Connect to a WebSocket server or an MQTT broker, send messages, subscribe to topics and watch what comes back, with a timestamped log you can search and save.',
	icon: 'cable',
	category: 'web',
	keywords: [
		'websocket',
		'ws',
		'wss',
		'socket',
		'mqtt',
		'broker',
		'mosquitto',
		'publish',
		'subscribe',
		'pubsub',
		'iot',
		'home assistant',
		'realtime',
		'api testing',
		'echo',
		'debug',
	],
	network:
		'Connects straight from your browser to the server address you type. Messages go only to that server; nothing passes through Tooli.',
});
