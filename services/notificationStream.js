const { EventEmitter } = require('events');

const stream = new EventEmitter();
stream.setMaxListeners(0);

const channelForUser = (userId) => `user:${userId}`;

const publishNotification = (notification) => {
  stream.emit(channelForUser(notification.user_id), notification.toJSON ? notification.toJSON() : notification);
};

const subscribeUserNotifications = (userId, listener) => {
  const channel = channelForUser(userId);
  stream.on(channel, listener);
  return () => stream.off(channel, listener);
};

module.exports = { publishNotification, subscribeUserNotifications };