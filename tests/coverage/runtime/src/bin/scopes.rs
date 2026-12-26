//! Keep tests outside the line denominator and flag functions for which LLVM
//! supplied no source mapping on either target.
use std::{env, fs, path::Path};

use proc_macro2::Span;
use syn::{
    Attribute, ImplItemFn, ItemFn, ItemImpl, ItemMod, TraitItemFn,
    spanned::Spanned,
    visit::{self, Visit},
};

fn test(attrs: &[Attribute]) -> bool {
    attrs.iter().any(|attr| {
        attr.path().is_ident("test")
            || (attr.path().is_ident("cfg")
                && attr.parse_args::<syn::Ident>().is_ok_and(|id| id == "test"))
    })
}

struct Inventory<'a>(&'a Path);

impl Inventory<'_> {
    fn span(&self, kind: &str, span: Span) {
        println!(
            "{kind}\t{}\t{}\t{}",
            self.0.display(),
            span.start().line,
            span.end().line
        );
    }

    fn function(&self, attrs: &[Attribute], span: Span) {
        self.span(if test(attrs) { "test" } else { "function" }, span);
    }

    fn external_test(&self, item: &ItemMod) {
        assert!(!item.attrs.iter().any(|a| a.path().is_ident("path")));
        let root = match self.0.file_stem().unwrap().to_str().unwrap() {
            "lib" | "mod" | "main" => self.0.parent().unwrap().to_owned(),
            _ => self.0.with_extension(""),
        };
        let base = root.join(item.ident.to_string());
        for path in [base.with_extension("rs"), base.join("mod.rs")] {
            if path.is_file() {
                let length = fs::read_to_string(&path).unwrap().lines().count();
                println!("test\t{}\t1\t{length}", path.display());
            }
        }
    }
}

impl<'ast> Visit<'ast> for Inventory<'_> {
    fn visit_item_mod(&mut self, node: &'ast ItemMod) {
        if test(&node.attrs) {
            self.span("test", node.span());
            if node.content.is_none() {
                self.external_test(node);
            }
        } else {
            visit::visit_item_mod(self, node);
        }
    }

    fn visit_item_impl(&mut self, node: &'ast ItemImpl) {
        if test(&node.attrs) {
            self.span("test", node.span());
        } else {
            visit::visit_item_impl(self, node);
        }
    }

    fn visit_item_fn(&mut self, node: &'ast ItemFn) {
        self.function(&node.attrs, node.span());
    }

    fn visit_impl_item_fn(&mut self, node: &'ast ImplItemFn) {
        self.function(&node.attrs, node.span());
    }

    fn visit_trait_item_fn(&mut self, node: &'ast TraitItemFn) {
        if node.default.is_some() {
            self.function(&node.attrs, node.span());
        }
    }
}

fn main() {
    for name in env::args_os().skip(1) {
        let path = Path::new(&name);
        let source = fs::read_to_string(path).unwrap();
        let file = syn::parse_file(&source).unwrap();
        if test(&file.attrs) {
            println!("test\t{}\t1\t{}", path.display(), source.lines().count());
        } else {
            Inventory(path).visit_file(&file);
        }
    }
}
