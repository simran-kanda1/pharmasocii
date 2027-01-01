export type CategoryEntry = string | { label: string; subSubcategories: string[] };
export type CategoryDict = Record<string, CategoryEntry[]>;

const normalize = (value: string) => value.trim().toLowerCase();

const uniqueByNormalized = (values: string[]) => {
    const seen = new Set<string>();
    const result: string[] = [];
    values.forEach((value) => {
        const normalized = normalize(value);
        if (!normalized || seen.has(normalized)) return;
        seen.add(normalized);
        result.push(value);
    });
    return result;
};

export function buildDisplayCategoryFields(
    categoryDict: CategoryDict | null,
    selectedCategories: string[],
    selectedSubcategories: string[],
    selectedSubSubcategories: string[]
) {
    const categoriesDisplay: string[] = [];
    const subcategoriesDisplay: string[] = [];

    const unprocessedCategories: string[] = [];
    const unprocessedSubcategories: string[] = [];
    const unprocessedSubSubcategories: string[] = [];

    selectedCategories.forEach(cat => {
        if (cat.includes(" > ")) {
            const parts = cat.split(" > ");
            categoriesDisplay.push(parts[parts.length - 1]);
        } else {
            unprocessedCategories.push(cat);
        }
    });

    selectedSubcategories.forEach(sub => {
        if (sub.includes(" > ")) {
            const parts = sub.split(" > ");
            if (parts.length >= 2) {
                categoriesDisplay.push(parts[0]);
                subcategoriesDisplay.push(parts[1]);
            } else {
                subcategoriesDisplay.push(parts[0]);
            }
        } else {
            unprocessedSubcategories.push(sub);
        }
    });

    selectedSubSubcategories.forEach(subSub => {
        if (subSub.includes(" > ")) {
            const parts = subSub.split(" > ");
            if (parts.length >= 3) {
                categoriesDisplay.push(parts[0]);
                subcategoriesDisplay.push(parts[1]);
            } else if (parts.length === 2) {
                subcategoriesDisplay.push(parts[0]);
            }
        } else {
            unprocessedSubSubcategories.push(subSub);
        }
    });

    if (categoryDict) {
        const subToCategory = new Map<string, string>();
        const subSubToSubAndCategory = new Map<string, { subcategory: string; category: string }>();

        Object.entries(categoryDict).forEach(([categoryLabel, entries]) => {
            (entries || []).forEach((entry) => {
                const subcategoryLabel = typeof entry === "string" ? entry : entry.label;
                subToCategory.set(normalize(subcategoryLabel), categoryLabel);

                if (typeof entry !== "string" && Array.isArray(entry.subSubcategories)) {
                    entry.subSubcategories.forEach((subSubLabel) => {
                        subSubToSubAndCategory.set(normalize(subSubLabel), {
                            subcategory: subcategoryLabel,
                            category: categoryLabel,
                        });
                    });
                }
            });
        });

        unprocessedCategories.forEach(cat => {
            categoriesDisplay.push(cat);
        });

        unprocessedSubcategories.forEach((subcategory) => {
            subcategoriesDisplay.push(subcategory);
            const parentCategory = subToCategory.get(normalize(subcategory));
            if (parentCategory) categoriesDisplay.push(parentCategory);
        });

        unprocessedSubSubcategories.forEach((subSubcategory) => {
            const relation = subSubToSubAndCategory.get(normalize(subSubcategory));
            if (relation) {
                subcategoriesDisplay.push(relation.subcategory);
                categoriesDisplay.push(relation.category);
            }
        });
    } else {
        unprocessedCategories.forEach(cat => categoriesDisplay.push(cat));
        unprocessedSubcategories.forEach(sub => subcategoriesDisplay.push(sub));
    }

    return {
        selectedCategoriesDisplay: uniqueByNormalized(categoriesDisplay),
        selectedSubcategoriesDisplay: uniqueByNormalized(subcategoriesDisplay),
    };
}

export function sanitizeLowestLevelSelections(
    categoryDict: CategoryDict | null,
    selectedCategories: string[],
    selectedSubcategories: string[],
    selectedSubSubcategories: string[]
) {
    if (!categoryDict) {
        return {
            selectedCategories: uniqueByNormalized(selectedCategories),
            selectedSubcategories: uniqueByNormalized(selectedSubcategories),
            selectedSubSubcategories: uniqueByNormalized(selectedSubSubcategories),
        };
    }

    const nonLeafCategoryTokens = new Set<string>();
    const nonLeafSubcategoryTokens = new Set<string>();

    Object.entries(categoryDict).forEach(([categoryLabel, entries]) => {
        if (Array.isArray(entries) && entries.length > 0) {
            nonLeafCategoryTokens.add(normalize(categoryLabel));
        }
        (entries || []).forEach((entry) => {
            if (typeof entry !== "string" && Array.isArray(entry.subSubcategories) && entry.subSubcategories.length > 0) {
                nonLeafSubcategoryTokens.add(normalize(entry.label));
            }
        });
    });

    const getLeafName = (key: string) => key.split(" > ").pop()?.trim() || "";

    const finalCategories = selectedCategories.filter((cat) => {
        const catLeaf = getLeafName(cat);
        const normCatLeaf = normalize(catLeaf);

        if (!nonLeafCategoryTokens.has(normCatLeaf)) {
            return true;
        }

        const hasSelectedChildren = 
            selectedSubcategories.some(sub => {
                if (sub.includes(" > ")) {
                    const parts = sub.split(" > ");
                    return normalize(parts[0]) === normCatLeaf;
                }
                return false;
            }) ||
            selectedSubSubcategories.some(ss => {
                if (ss.includes(" > ")) {
                    const parts = ss.split(" > ");
                    return normalize(parts[0]) === normCatLeaf;
                }
                return false;
            });

        if (hasSelectedChildren) return false;

        return !selectedSubcategories.some(sub => {
            if (!sub.includes(" > ")) {
                const entries = categoryDict[catLeaf] || [];
                return entries.some(entry => normalize(getSubLabel(entry)) === normalize(sub));
            }
            return false;
        });
    });

    const finalSubcategories = selectedSubcategories.filter((sub) => {
        const subParts = sub.includes(" > ") ? sub.split(" > ") : [sub];
        const subLeaf = subParts[subParts.length - 1];
        const normSubLeaf = normalize(subLeaf);

        if (!nonLeafSubcategoryTokens.has(normSubLeaf)) {
            return true;
        }

        const hasSelectedSubSub = selectedSubSubcategories.some(ss => {
            if (ss.includes(" > ")) {
                const ssParts = ss.split(" > ");
                if (sub.includes(" > ")) {
                    return normalize(ssParts[0]) === normalize(subParts[0]) && normalize(ssParts[1]) === normSubLeaf;
                }
                return normalize(ssParts[1]) === normSubLeaf;
            }
            return false;
        });

        if (hasSelectedSubSub) return false;

        return !selectedSubSubcategories.some(ss => {
            if (!ss.includes(" > ")) {
                let foundRelation = false;
                Object.values(categoryDict).forEach(entries => {
                    entries.forEach(entry => {
                        if (typeof entry !== "string" && normalize(entry.label) === normSubLeaf) {
                            if (entry.subSubcategories.some(item => normalize(item) === normalize(ss))) {
                                foundRelation = true;
                            }
                        }
                    });
                });
                return foundRelation;
            }
            return false;
        });
    });

    return {
        selectedCategories: uniqueByNormalized(finalCategories),
        selectedSubcategories: uniqueByNormalized(finalSubcategories),
        selectedSubSubcategories: uniqueByNormalized(selectedSubSubcategories),
    };
}

const getSubLabel = (entry: CategoryEntry): string =>
    typeof entry === "string" ? entry : entry.label;

export function matchCategoryOrSub(itemKey: string, filterKey: string): boolean {
    const normItem = itemKey.trim().toLowerCase();
    const normFilter = filterKey.trim().toLowerCase();
    if (normItem === normFilter) return true;
    
    const itemIsComposite = normItem.includes(">");
    const filterIsComposite = normFilter.includes(">");
    
    if (itemIsComposite && filterIsComposite) {
        return normItem === normFilter;
    }
    if (itemIsComposite && !filterIsComposite) {
        const itemLeaf = normItem.split(">").pop()?.trim() || "";
        return itemLeaf === normFilter;
    }
    if (!itemIsComposite && filterIsComposite) {
        const filterLeaf = normFilter.split(">").pop()?.trim() || "";
        return normItem === filterLeaf;
    }
    return normItem === normFilter;
}


/**
 * Older listings saved bare labels ("Clinical Development") instead of full paths
 * ("Artifical Intelligence > Clinical Development"). Pickers matched those bare labels
 * by name, so the same subcategory showed up ticked under every category that has it.
 * This rewrites bare values into full paths so pickers can match on the exact path only.
 * When a label exists under several categories, the one the listing already uses wins.
 */
export function upgradeLegacySelections(
    categoryDict: CategoryDict | null,
    selectedCategories: string[],
    selectedSubcategories: string[],
    selectedSubSubcategories: string[],
) {
    const hasBare =
        selectedSubcategories.some((s) => !s.includes(" > ")) ||
        selectedSubSubcategories.some((s) => !s.includes(" > "));
    if (!categoryDict || !hasBare) {
        return { selectedCategories, selectedSubcategories, selectedSubSubcategories, changed: false };
    }

    const usedAreas = new Set<string>();
    [...selectedCategories, ...selectedSubcategories, ...selectedSubSubcategories].forEach((v) => {
        const area = v.includes(" > ") ? v.split(" > ")[0].trim() : v.trim();
        if (area) usedAreas.add(normalize(area));
    });
    const prefer = <T extends { area: string }>(hits: T[]): T | undefined =>
        hits.find((h) => usedAreas.has(normalize(h.area))) || hits[0];

    const subHits = (label: string) => {
        const hits: { area: string; sub: string }[] = [];
        Object.entries(categoryDict).forEach(([area, entries]) =>
            (entries || []).forEach((entry) => {
                const sub = getSubLabel(entry);
                if (normalize(sub) === normalize(label)) hits.push({ area, sub });
            }),
        );
        return hits;
    };
    const subSubHits = (label: string) => {
        const hits: { area: string; sub: string; subSub: string }[] = [];
        Object.entries(categoryDict).forEach(([area, entries]) =>
            (entries || []).forEach((entry) => {
                if (typeof entry === "string") return;
                (entry.subSubcategories || []).forEach((ss) => {
                    if (normalize(ss) === normalize(label)) hits.push({ area, sub: entry.label, subSub: ss });
                });
            }),
        );
        return hits;
    };

    const subs = selectedSubcategories.map((s) => {
        if (s.includes(" > ")) return s;
        const hit = prefer(subHits(s));
        return hit ? `${hit.area} > ${hit.sub}` : s;
    });
    const subSubs = selectedSubSubcategories.map((s) => {
        if (s.includes(" > ")) return s;
        const hit = prefer(subSubHits(s));
        return hit ? `${hit.area} > ${hit.sub} > ${hit.subSub}` : s;
    });

    return {
        selectedCategories,
        selectedSubcategories: uniqueByNormalized(subs),
        selectedSubSubcategories: uniqueByNormalized(subSubs),
        changed: true,
    };
}

type CategoryPath = { area: string; sub: string; subSub?: string };
type CategoryIndex = {
    areas: Map<string, string>;
    subs: Map<string, CategoryPath>;
    subSubs: Map<string, CategoryPath>;
    subsByLabel: Map<string, CategoryPath[]>;
    subSubsByLabel: Map<string, CategoryPath[]>;
};

const categoryIndexCache = new WeakMap<CategoryDict, CategoryIndex>();
const pathKey = (...parts: string[]) => parts.map(normalize).join(" > ");
const splitPath = (value: string) => value.split(" > ").map((p) => p.trim());

function getCategoryIndex(dict: CategoryDict): CategoryIndex {
    const cached = categoryIndexCache.get(dict);
    if (cached) return cached;
    const index: CategoryIndex = { areas: new Map(), subs: new Map(), subSubs: new Map(), subsByLabel: new Map(), subSubsByLabel: new Map() };
    const push = (map: Map<string, CategoryPath[]>, label: string, path: CategoryPath) => {
        const key = normalize(label);
        map.set(key, [...(map.get(key) || []), path]);
    };
    Object.entries(dict).forEach(([area, entries]) => {
        index.areas.set(normalize(area), area);
        (entries || []).forEach((entry) => {
            const sub = getSubLabel(entry);
            index.subs.set(pathKey(area, sub), { area, sub });
            push(index.subsByLabel, sub, { area, sub });
            if (typeof entry === "string") return;
            (entry.subSubcategories || []).forEach((subSub) => {
                index.subSubs.set(pathKey(area, sub, subSub), { area, sub, subSub });
                push(index.subSubsByLabel, subSub, { area, sub, subSub });
            });
        });
    });
    categoryIndexCache.set(dict, index);
    return index;
}

const stringList = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "") : [];

/**
 * Splits saved selections into the ones that exist in the current category list (in its exact spelling)
 * and the ones that no longer do.
 */
export function splitCurrentSelections(
    dict: CategoryDict,
    selectedCategories: string[],
    selectedSubcategories: string[],
    selectedSubSubcategories: string[],
) {
    const index = getCategoryIndex(dict);
    const upgraded = upgradeLegacySelections(dict, stringList(selectedCategories), stringList(selectedSubcategories), stringList(selectedSubSubcategories));
    const current = { selectedCategories: [] as string[], selectedSubcategories: [] as string[], selectedSubSubcategories: [] as string[] };
    const retired = { selectedCategories: [] as string[], selectedSubcategories: [] as string[], selectedSubSubcategories: [] as string[] };
    upgraded.selectedCategories.forEach((v) => {
        const hit = index.areas.get(normalize(v));
        if (hit) current.selectedCategories.push(hit);
        else retired.selectedCategories.push(v);
    });
    upgraded.selectedSubcategories.forEach((v) => {
        const hit = index.subs.get(pathKey(...splitPath(v)));
        if (hit) current.selectedSubcategories.push(`${hit.area} > ${hit.sub}`);
        else retired.selectedSubcategories.push(v);
    });
    upgraded.selectedSubSubcategories.forEach((v) => {
        const hit = index.subSubs.get(pathKey(...splitPath(v)));
        if (hit) current.selectedSubSubcategories.push(`${hit.area} > ${hit.sub} > ${hit.subSub}`);
        else retired.selectedSubSubcategories.push(v);
    });
    (Object.keys(current) as (keyof typeof current)[]).forEach((k) => {
        current[k] = uniqueByNormalized(current[k]);
    });
    return { current, retired };
}

export type ListingCategoryGroup = { area: string; subs: { label: string; subSubs: string[] }[] };

/** The categories saved on a listing that still exist in the current list, grouped for display. */
export function getCurrentListingCategories(dict: CategoryDict, item: Record<string, any>): ListingCategoryGroup[] {
    const index = getCategoryIndex(dict);
    const tree = new Map<string, Map<string, Set<string>>>();
    const add = ({ area, sub, subSub }: { area: string; sub?: string; subSub?: string }) => {
        if (!tree.has(area)) tree.set(area, new Map());
        if (!sub) return;
        const subs = tree.get(area)!;
        if (!subs.has(sub)) subs.set(sub, new Set());
        if (subSub) subs.get(sub)!.add(subSub);
    };

    const areaValues = [
        ...stringList(item.selectedCategories),
        ...stringList(item.selectedCategoriesDisplay),
        ...stringList(item.categories),
        ...(typeof item.categories === "string" ? item.categories.split(",") : []),
        ...stringList([item.category, item.consultingCategory, item.eventCategory, item.jobCategory]),
    ];
    const subValues = [...stringList(item.selectedSubcategories), ...stringList(item.subcategories)];
    const subSubValues = [...stringList(item.selectedSubSubcategories), ...stringList(item.subSubcategories)];

    const usedAreas = new Set<string>();
    [...areaValues, ...subValues, ...subSubValues].forEach((v) => {
        const parts = splitPath(v);
        const area = index.areas.get(normalize(parts[0]));
        if (area) usedAreas.add(area);
    });
    const findBare = (label: string, preferSubSub = false) => {
        const key = normalize(label);
        const subs = index.subsByLabel.get(key) || [];
        const subSubs = index.subSubsByLabel.get(key) || [];
        const hits = preferSubSub ? [...subSubs, ...subs] : [...subs, ...subSubs];
        return hits.find((h) => usedAreas.has(h.area)) || hits[0];
    };

    const claimed = new Set<string>();
    [...subValues.map((v) => [v, false] as const), ...subSubValues.map((v) => [v, true] as const)].forEach(([v, isSubSub]) => {
        const parts = splitPath(v);
        if (parts.length > 1) {
            parts.slice(1).forEach((p) => claimed.add(normalize(p)));
            const hit = parts.length === 2 ? index.subs.get(pathKey(...parts)) : index.subSubs.get(pathKey(...parts));
            if (hit) add(hit);
            return;
        }
        const hit = findBare(v, isSubSub);
        if (hit) add(hit);
    });
    // Display copies only add something when the full paths are missing.
    stringList(item.selectedSubcategoriesDisplay).forEach((v) => {
        if (claimed.has(normalize(v))) return;
        const hit = findBare(v);
        if (hit) add(hit);
    });
    areaValues.forEach((v) => {
        const area = index.areas.get(normalize(v));
        if (area) add({ area });
        else if (!claimed.has(normalize(v))) {
            // Older listings saved subcategories in the category field.
            const hit = findBare(v);
            if (hit) add(hit);
        }
    });

    const byLabel = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });
    return Array.from(tree.keys()).sort(byLabel).map((area) => {
        const subs = tree.get(area)!;
        return {
            area,
            subs: Array.from(subs.keys()).sort(byLabel).map((label) => ({ label, subSubs: Array.from(subs.get(label)!).sort(byLabel) })),
        };
    });
}

/** Flat lists of the same categories, with subcategories as full "Category > Subcategory" paths. */
export function getCurrentListingCategoryLists(dict: CategoryDict, item: Record<string, any>) {
    const groups = getCurrentListingCategories(dict, item);
    return {
        categories: groups.map((g) => g.area),
        subcategories: groups.flatMap((g) => g.subs.map((s) => `${g.area} > ${s.label}`)),
        subSubcategories: groups.flatMap((g) => g.subs.flatMap((s) => s.subSubs.map((ss) => `${g.area} > ${s.label} > ${ss}`))),
    };
}
