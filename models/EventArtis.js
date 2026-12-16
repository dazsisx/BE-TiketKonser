const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const EventArtis = sequelize.define(
  'EventArtis',
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    event_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'events',
        key: 'id',
      },
    },
    artis_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'artis',
        key: 'id',
      },
    },
    urutan: {
      type: DataTypes.SMALLINT,
      allowNull: true,
      defaultValue: 0,
      comment: 'Urutan tampil artis di UI. 0 = headliner, 1+ = supporting acts.',
    },
  },
  {
    tableName: 'event_artis',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: false,
    underscored: true,
  }
);

module.exports = EventArtis;
