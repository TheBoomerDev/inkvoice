import { Check, ChevronsUpDown, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useTranslation } from "@/i18n";

export interface CategoryOption {
  /** Category name as stored on the expense (`Software`, `Telecom`, …). */
  name: string;
  /** How many expenses already use it — the list is ordered by this. */
  count?: number;
}

interface CategoryComboboxProps {
  value: string;
  onChange: (name: string) => void;
  options: CategoryOption[];
  placeholder?: string;
  disabled?: boolean;
}

/**
 * Free-text category picker with suggestions.
 *
 * A plain `<datalist>` cannot rank by use, cannot show how often a category is
 * picked and ignores the keyboard once the list is long, so manual entry drifted
 * away from the categories the importer writes. This keeps both in one list:
 * suggestions come from the expenses already stored, and typing a brand-new
 * category is still one Enter away.
 */
export function CategoryCombobox({
  value,
  onChange,
  options,
  placeholder,
  disabled,
}: CategoryComboboxProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const typed = query.trim();
  const matches = useMemo(() => {
    if (!typed) return options;
    const needle = typed.toLowerCase();
    return options.filter((o) => o.name.toLowerCase().includes(needle));
  }, [options, typed]);
  // Two groups: what the expenses actually use, then the importer's usual
  // classifications that nobody has picked yet.
  const used = matches.filter((o) => (o.count ?? 0) > 0);
  const unused = matches.filter((o) => !o.count);
  const isExisting = options.some((o) => o.name.toLowerCase() === typed.toLowerCase());
  const canUseTyped = typed.length > 0 && !isExisting && typed !== value;

  const pick = (name: string) => {
    onChange(name);
    setQuery("");
    setOpen(false);
  };

  const renderOption = (option: CategoryOption) => (
    <CommandItem
      key={option.name}
      value={option.name}
      data-checked={option.name === value}
      onSelect={() => pick(option.name)}
    >
      <Check className={`h-4 w-4 ${option.name === value ? "" : "opacity-0"}`} aria-hidden />
      <span className="truncate">{option.name}</span>
      {option.count ? (
        <span className="ml-auto pl-2 text-xs text-muted-foreground tabular-nums">
          {option.count}
        </span>
      ) : null}
    </CommandItem>
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger
        disabled={disabled}
        render={
          <Button type="button" variant="outline" className="w-full justify-between font-normal" />
        }
      >
        <span className={value ? "truncate" : "truncate text-muted-foreground"}>
          {value || placeholder || t("expenses.category")}
        </span>
        <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(22rem,calc(100vw-2rem))] p-0">
        <Command shouldFilter={false}>
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={t("expenses.category_search")}
          />
          <CommandList>
            {canUseTyped && (
              <CommandGroup heading={t("expenses.category_new_group")}>
                <CommandItem value={`__new__${typed}`} onSelect={() => pick(typed)}>
                  <Plus className="h-4 w-4" />
                  {t("expenses.category_use", { name: typed })}
                </CommandItem>
              </CommandGroup>
            )}
            {used.length > 0 && (
              <CommandGroup heading={t("expenses.category_frequent")}>
                {used.map(renderOption)}
              </CommandGroup>
            )}
            {unused.length > 0 && (
              <CommandGroup heading={t("expenses.category_usual")}>
                {unused.map(renderOption)}
              </CommandGroup>
            )}
            {matches.length === 0 && !canUseTyped && (
              <CommandEmpty>{t("expenses.category_no_matches")}</CommandEmpty>
            )}
            {value && (
              <CommandGroup>
                <CommandItem value="__none__" onSelect={() => pick("")}>
                  {t("expenses.category_none")}
                </CommandItem>
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
