function label(prefix, value) {
  if (Number.isInteger(value) && value >= 1 && value <= 25) {
    return `${prefix} ${value}`;
  }
  return "Desconhecido";
}

export function categoryLabel(value) {
  return label("Categoria", value);
}

export function sectorLabel(value) {
  return label("Setor", value);
}

export function statusLabel(value) {
  return label("Status", value);
}

export function priorityLabel(value) {
  return label("Prioridade", value);
}

export function locationLabel(value) {
  return label("Local", value);
}

export function equipmentLabel(value) {
  return label("Equipamento", value);
}
