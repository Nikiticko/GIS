export const isInjectWorkType = (name: string | undefined) => {
  const normalized = name?.trim().toUpperCase();
  return normalized === "INJECT" || normalized === "ІНʼЄКТУВАННЯ INJECT";
};

export const displayWorkTypeName = (name: string) => isInjectWorkType(name) ? "Інʼєктування INJECT" : name;
