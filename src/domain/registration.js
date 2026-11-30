const bad = () => {
  throw Object.assign(new Error("REGISTRATION_INVALID_PROFILE"), {
    code: "REGISTRATION_INVALID_PROFILE",
  });
};
export function studentProfile(p) {
  if (
    !p ||
    Object.keys(p).sort().join(",") !==
      "address,contacts,email,phone,preferredName,sponsors"
  )
    bad();
  const text = (x, max) => {
    if (x === null) return null;
    if (typeof x !== "string" || !x.trim() || x.trim().length > max) bad();
    return x.trim().normalize("NFKC");
  };
  const email = (x) => {
    const value = text(x, 254)?.toLowerCase() ?? null;
    if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) bad();
    return value;
  };
  function list(rows, sponsor = false) {
    if (!Array.isArray(rows) || rows.length > 10) bad();
    return rows.map((r) => {
      const keys = sponsor
        ? "email,name,phone,reference"
        : "email,isEmergency,name,phone,relationship";
      if (!r || Object.keys(r).sort().join(",") !== keys) bad();
      const name = text(r.name, 120);
      if (!name) bad();
      if (!sponsor && typeof r.isEmergency !== "boolean") bad();
      return {
        name,
        phone: text(r.phone, 50),
        email: email(r.email),
        ...(sponsor
          ? { reference: text(r.reference, 200) }
          : {
              relationship: text(r.relationship, 100),
              isEmergency: r.isEmergency,
            }),
      };
    });
  }
  return {
    preferredName: text(p.preferredName, 100),
    email: email(p.email),
    phone: text(p.phone, 50),
    address: text(p.address, 1000),
    contacts: list(p.contacts),
    sponsors: list(p.sponsors, true),
  };
}
