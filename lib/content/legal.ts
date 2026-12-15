// Shape of the legal pages copied from login2 (Terms, Privacy Policy).
export type LegalBlock = {
  tag:      "h2" | "h3" | "h4" | "p" | "li";
  html:     string;
  /** Anchor, as on login2 (part-1, s-1 …): the "On this page" links go here */
  id?:      string;
  /** The address box */
  addr?:    boolean;
  /** A list item that starts a new list right after another list */
  newList?: boolean;
};

export type LegalPage = {
  /** Title; titleEm is its second, italic part ("Privacy" + "policy.") */
  title:   string;
  titleEm: string;
  /** "Pronuvia, Inc. · Last updated …" */
  lead:    string;
  /** Buttons under the lead to a part of the page */
  jump?:   { href: string; label: string }[];
  blocks:  LegalBlock[];
};
