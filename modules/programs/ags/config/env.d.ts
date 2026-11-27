declare const SRC: string

// ts-for-gir declares the interface's signal but inherits only Object.connect.
declare module "gi://Gio?version=2.0" {
  namespace Gio {
    interface ListModel {
      connect: import("gi://GObject?version=2.0").default.Object["connect"] &
        ((
          signal: "items-changed",
          callback: (model: ListModel, position: number, removed: number, added: number) => void,
        ) => number)
    }
  }
}

declare module "inline:*" {
  const content: string
  export default content
}

declare module "*.scss" {
  const content: string
  export default content
}

declare module "*.blp" {
  const content: string
  export default content
}

declare module "*.css" {
  const content: string
  export default content
}
